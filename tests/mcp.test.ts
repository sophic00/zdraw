import { describe, expect, it } from "vitest";
import { applyOps, type BoardOp } from "../shared/ops";
import {
  type BackgroundStyle,
  type BoardSnapshot,
  type BoardSummary,
  type CanvasElement,
  defaultForkTitle,
} from "../shared/schema";
import { isOwnerAuthorized } from "../worker/auth";
import { handleMcpRequest } from "../worker/mcp";
import type { BoardStore } from "../worker/store";

function createMemoryStore(): BoardStore {
  const boards = new Map<string, BoardSnapshot>();
  let seq = 1;

  return {
    async listBoards(): Promise<BoardSummary[]> {
      return Array.from(boards.values()).map((b) => ({
        id: b.id,
        title: b.title,
        shareToken: b.shareToken,
        elementCount: b.elements.length,
        createdAt: b.createdAt,
        updatedAt: b.updatedAt,
      }));
    },
    async createBoard(
      title = "Untitled Board",
      initialElements: CanvasElement[] = [],
      background: BackgroundStyle = "dots",
    ) {
      const id = `brd_${seq++}`;
      const now = Date.now();
      const board: BoardSnapshot = {
        id,
        title,
        background,
        shareToken: null,
        version: 1,
        createdAt: now,
        updatedAt: now,
        elements: initialElements,
      };
      boards.set(id, board);
      return board;
    },
    async forkBoard(boardId: string, title?: string) {
      const source = boards.get(boardId);
      if (!source) return null;
      return this.createBoard(
        title?.trim().slice(0, 160) || defaultForkTitle(source.title),
        structuredClone(source.elements),
        source.background,
      );
    },
    async getBoard(boardId: string) {
      return boards.get(boardId) ?? null;
    },
    async applyOps(boardId: string, ops: BoardOp[]) {
      const existing = boards.get(boardId);
      if (!existing) return null;
      const next = applyOps(
        { title: existing.title, background: existing.background, elements: existing.elements },
        ops,
      );
      const updated: BoardSnapshot = {
        ...existing,
        title: next.title,
        background: next.background,
        elements: next.elements,
        version: existing.version + 1,
        updatedAt: Date.now(),
      };
      boards.set(boardId, updated);
      return updated;
    },
    async deleteBoard(boardId: string) {
      return boards.delete(boardId);
    },
    async setShareToken(boardId: string, enabled: boolean) {
      const existing = boards.get(boardId);
      if (!existing) return null;
      const updated = { ...existing, shareToken: enabled ? `share_${boardId}` : null };
      boards.set(boardId, updated);
      return updated;
    },
    async resolveShareToken(token: string) {
      for (const b of boards.values()) {
        if (b.shareToken === token) return b.id;
      }
      return null;
    },
    async getBoardByShareToken(token: string) {
      for (const b of boards.values()) {
        if (b.shareToken === token) return b;
      }
      return null;
    },
  };
}

async function callMcp(store: BoardStore, method: string, params?: unknown, id: number | string = 1) {
  const req = new Request("http://localhost:5173/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const res = await handleMcpRequest(req, store);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("Remote MCP & auth", () => {
  it("enforces Bearer token auth cleanly", async () => {
    const env = { ZDRAW_TOKEN: "super-secret" };
    expect(
      await isOwnerAuthorized(new Request("http://localhost/mcp", { method: "POST" }), env),
    ).toBe(false);
    expect(
      await isOwnerAuthorized(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: { Authorization: "Bearer wrong" },
        }),
        env,
      ),
    ).toBe(false);
    expect(
      await isOwnerAuthorized(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: { Authorization: "Bearer super-secret" },
        }),
        env,
      ),
    ).toBe(true);
  });

  it("handles initialize, tools/list, and full diagramming lifecycle", async () => {
    const store = createMemoryStore();

    const init = await callMcp(store, "initialize", { protocolVersion: "2025-03-26" });
    expect(init.status).toBe(200);
    expect((init.body.result as { serverInfo: { name: string } }).serverInfo.name).toBe("zdraw");

    const listTools = await callMcp(store, "tools/list");
    const tools = (listTools.body.result as { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> }).tools;
    expect(tools.length).toBe(11);
    for (const t of tools) {
      expect(t.inputSchema.$schema).toBeUndefined();
    }

    // Create board
    const created = await callMcp(store, "tools/call", {
      name: "create_board",
      arguments: { title: "Infra" },
    });
    const createdText = ((created.body.result as { content: Array<{ text: string }> }).content[0]!).text;
    const { boardId } = JSON.parse(createdText) as { boardId: string };
    expect(boardId).toBe("brd_1");

    // Layout diagram
    const laid = await callMcp(store, "tools/call", {
      name: "layout_diagram",
      arguments: {
        boardId,
        nodes: [
          { id: "ui", label: "Browser" },
          { id: "api", label: "Worker" },
        ],
        edges: [{ from: "ui", to: "api", label: "POST /mcp" }],
      },
    });
    expect((laid.body.result as { isError?: boolean }).isError).toBeUndefined();

    // Draw & connect extra element
    await callMcp(store, "tools/call", {
      name: "draw_elements",
      arguments: {
        boardId,
        elements: [{ id: "db", type: "ellipse", x: 620, y: 120, label: "SQLite DO" }],
      },
    });
    await callMcp(store, "tools/call", {
      name: "connect_elements",
      arguments: {
        boardId,
        connections: [{ from: "api", to: "db", label: "RPC" }],
      },
    });

    // Import Mermaid sequence block (mode=block via Pele)
    const seqRes = await callMcp(store, "tools/call", {
      name: "import_mermaid",
      arguments: {
        boardId,
        mode: "block",
        x: 100,
        y: 300,
        code: "sequenceDiagram\n  User->>Worker: Request\n  Worker-->>User: 200 OK",
      },
    });
    expect((seqRes.body.result as { isError?: boolean }).isError).toBeUndefined();

    // Update & delete
    await callMcp(store, "tools/call", {
      name: "update_elements",
      arguments: {
        boardId,
        updates: [{ id: "db", changes: { label: "BoardDO SQLite" } }],
      },
    });

    const got = await callMcp(store, "tools/call", {
      name: "get_board",
      arguments: { boardId },
    });
    const boardData = JSON.parse(
      ((got.body.result as { content: Array<{ text: string }> }).content[0]!).text,
    ) as { elements: CanvasElement[] };

    expect(boardData.elements.some((e) => e.id === "db" && e.label === "BoardDO SQLite")).toBe(true);
    expect(boardData.elements.some((e) => e.type === "mermaid")).toBe(true);

    await callMcp(store, "tools/call", {
      name: "delete_elements",
      arguments: { boardId, ids: ["db"] },
    });

    const boardAfterDelete = await store.getBoard(boardId);
    expect(boardAfterDelete?.elements.some((e) => e.id === "db")).toBe(false);
  });

  it("deduplicates overlapping node IDs when import_mermaid runs twice with replace=false", async () => {
    const store = createMemoryStore();
    const created = await store.createBoard("Dedupe");

    const first = await callMcp(store, "tools/call", {
      name: "import_mermaid",
      arguments: {
        boardId: created.id,
        mode: "shapes",
        replace: false,
        code: "flowchart LR\n  A[First A] --> B[First B]",
      },
    });
    expect((first.body.result as { isError?: boolean }).isError).toBeUndefined();

    const second = await callMcp(store, "tools/call", {
      name: "import_mermaid",
      arguments: {
        boardId: created.id,
        mode: "shapes",
        replace: false,
        code: "flowchart LR\n  A[Second A] --> B[Second B]",
      },
    });
    expect((second.body.result as { isError?: boolean }).isError).toBeUndefined();

    const board = await store.getBoard(created.id);
    const labels = (board?.elements ?? []).filter((e) => e.type !== "arrow").map((e) => e.label);
    expect(labels).toContain("First A");
    expect(labels).toContain("First B");
    expect(labels).toContain("Second A");
    expect(labels).toContain("Second B");
  });

  it("reports not_found and invalid errors in update_elements instead of claiming success", async () => {
    const store = createMemoryStore();
    const created = await store.createBoard("Patch Validation");
    await callMcp(store, "tools/call", {
      name: "draw_elements",
      arguments: {
        boardId: created.id,
        elements: [{ id: "box1", type: "rectangle", x: 10, y: 10, label: "Box" }],
      },
    });

    // All updates invalid/missing -> isError: true
    const allBad = await callMcp(store, "tools/call", {
      name: "update_elements",
      arguments: {
        boardId: created.id,
        updates: [
          { id: "missing_id", changes: { x: 50 } },
          { id: "box1", changes: { opacity: 5 } },
        ],
      },
    });
    expect((allBad.body.result as { isError?: boolean }).isError).toBe(true);

    // Partial success reports updatedCount + notFound + invalid
    const partial = await callMcp(store, "tools/call", {
      name: "update_elements",
      arguments: {
        boardId: created.id,
        updates: [
          { id: "box1", changes: { x: 42 } },
          { id: "missing_id", changes: { x: 50 } },
          { id: "box1", changes: { opacity: -2 } },
        ],
      },
    });
    const res = partial.body.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(res.isError).toBeUndefined();
    const payload = JSON.parse(res.content[0]!.text) as {
      updatedCount: number;
      updatedIds: string[];
      notFound?: string[];
      invalid?: Array<{ id: string; error: string }>;
    };
    expect(payload.updatedCount).toBe(1);
    expect(payload.updatedIds).toEqual(["box1"]);
    expect(payload.notFound).toEqual(["missing_id"]);
    expect(payload.invalid?.[0]?.id).toBe("box1");
  });

  it("forks an existing board via fork_board and isolates subsequent edits", async () => {
    const store = createMemoryStore();
    const source = await store.createBoard("Original");
    await callMcp(store, "tools/call", {
      name: "draw_elements",
      arguments: {
        boardId: source.id,
        elements: [{ id: "n1", type: "rectangle", x: 10, y: 20, label: "Service" }],
      },
    });

    const forkRes = await callMcp(store, "tools/call", {
      name: "fork_board",
      arguments: { boardId: source.id },
    });
    const forkResult = forkRes.body.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(forkResult.isError).toBeUndefined();
    const forkedMeta = JSON.parse(forkResult.content[0]!.text) as {
      boardId: string;
      sourceBoardId: string;
      title: string;
      elementCount: number;
      url: string;
    };
    expect(forkedMeta.boardId).not.toBe(source.id);
    expect(forkedMeta.sourceBoardId).toBe(source.id);
    expect(forkedMeta.title).toBe("Original (Copy)");
    expect(forkedMeta.elementCount).toBe(1);
    expect(forkedMeta.url).toContain(forkedMeta.boardId);

    const customRes = await callMcp(store, "tools/call", {
      name: "fork_board",
      arguments: { boardId: source.id, title: "Experiment Branch" },
    });
    const customMeta = JSON.parse(
      ((customRes.body.result as { content: Array<{ text: string }> }).content[0]!).text,
    ) as { boardId: string; title: string };
    expect(customMeta.title).toBe("Experiment Branch");

    await callMcp(store, "tools/call", {
      name: "update_elements",
      arguments: {
        boardId: forkedMeta.boardId,
        updates: [{ id: "n1", changes: { label: "Forked Service" } }],
      },
    });
    expect((await store.getBoard(source.id))?.elements[0]?.label).toBe("Service");
    expect((await store.getBoard(forkedMeta.boardId))?.elements[0]?.label).toBe("Forked Service");

    const missing = await callMcp(store, "tools/call", {
      name: "fork_board",
      arguments: { boardId: "brd_missing" },
    });
    expect((missing.body.result as { isError?: boolean }).isError).toBe(true);
  });
});
