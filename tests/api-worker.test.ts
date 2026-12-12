import { describe, expect, it } from "vitest";
import { applyOps, type BoardOp } from "../shared/ops";
import type { BoardSnapshot, BoardSummary, CanvasElement } from "../shared/schema";
import type { Env } from "../worker/env";
import { handleWorkerRequest } from "../worker/router";
import type { BoardStore } from "../worker/store";

function createTestStore(): BoardStore {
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
    async createBoard(title = "Untitled Board", initialElements: CanvasElement[] = []) {
      const id = `brd_${seq++}`;
      const now = Date.now();
      const board: BoardSnapshot = {
        id,
        title,
        background: "dots",
        shareToken: null,
        version: 1,
        createdAt: now,
        updatedAt: now,
        elements: initialElements,
      };
      boards.set(id, board);
      return board;
    },
    async getBoard(boardId) {
      return boards.get(boardId) ?? null;
    },
    async applyOps(boardId, ops: BoardOp[]) {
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
    async deleteBoard(boardId) {
      return boards.delete(boardId);
    },
    async setShareToken(boardId, enabled) {
      const existing = boards.get(boardId);
      if (!existing) return null;
      const updated = { ...existing, shareToken: enabled ? `share_${boardId}` : null };
      boards.set(boardId, updated);
      return updated;
    },
    async resolveShareToken(token) {
      for (const b of boards.values()) {
        if (b.shareToken === token) return b.id;
      }
      return null;
    },
    async getBoardByShareToken(token) {
      for (const b of boards.values()) {
        if (b.shareToken === token) return b;
      }
      return null;
    },
  };
}

function makeEnv(token?: string): Env {
  return {
    ZDRAW_TOKEN: token,
    BOARD_DIRECTORY: {} as Env["BOARD_DIRECTORY"],
    BOARD_DO: {} as Env["BOARD_DO"],
  };
}

describe("Worker HTTP router", () => {
  it("fails closed with 503 when ZDRAW_TOKEN is unset and 401 when unauthenticated", async () => {
    const store = createTestStore();

    const unconfigured = await handleWorkerRequest(
      new Request("http://localhost/api/boards"),
      makeEnv(undefined),
      store,
    );
    expect(unconfigured.status).toBe(503);

    const env = makeEnv("secret-123");
    const unauthApi = await handleWorkerRequest(
      new Request("http://localhost/api/boards"),
      env,
      store,
    );
    expect(unauthApi.status).toBe(401);

    const unauthMcp = await handleWorkerRequest(
      new Request("http://localhost/mcp", { method: "POST" }),
      env,
      store,
    );
    expect(unauthMcp.status).toBe(401);
  });

  it("authenticates via login cookie, manages boards/share links, and clears cookie on logout", async () => {
    const store = createTestStore();
    const env = makeEnv("secret-123");

    const loginRes = await handleWorkerRequest(
      new Request("https://zdraw.example/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "secret-123" }),
      }),
      env,
      store,
    );
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    const cookiePair = setCookie.split(";")[0]!;

    const createRes = await handleWorkerRequest(
      new Request("https://zdraw.example/api/boards", {
        method: "POST",
        headers: { Cookie: cookiePair, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Router Board" }),
      }),
      env,
      store,
    );
    expect(createRes.status).toBe(201);
    const { board } = (await createRes.json()) as { board: BoardSnapshot };

    // Enable read-only share link and verify public GET /api/share/:token
    const shareEnableRes = await handleWorkerRequest(
      new Request(`https://zdraw.example/api/boards/${board.id}/share`, {
        method: "POST",
        headers: { Cookie: cookiePair, "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      }),
      env,
      store,
    );
    expect(shareEnableRes.status).toBe(200);
    const { shareToken } = (await shareEnableRes.json()) as { shareToken: string };

    const publicShare = await handleWorkerRequest(
      new Request(`https://zdraw.example/api/share/${shareToken}`),
      env,
      store,
    );
    expect(publicShare.status).toBe(200);
    const shareBody = (await publicShare.json()) as { board: BoardSnapshot; role: string };
    expect(shareBody.role).toBe("viewer");
    expect(shareBody.board.id).toBe(board.id);

    // Revoke share link -> 404
    await handleWorkerRequest(
      new Request(`https://zdraw.example/api/boards/${board.id}/share`, {
        method: "POST",
        headers: { Cookie: cookiePair, "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      }),
      env,
      store,
    );
    const revokedShare = await handleWorkerRequest(
      new Request(`https://zdraw.example/api/share/${shareToken}`),
      env,
      store,
    );
    expect(revokedShare.status).toBe(404);

    // Logout clears cookie
    const logoutRes = await handleWorkerRequest(
      new Request("https://zdraw.example/api/auth/logout", { method: "POST" }),
      env,
      store,
    );
    expect(logoutRes.headers.get("Set-Cookie")).toContain("Max-Age=0");
  });

  it("imports sequenceDiagram as shapes via REST /mermaid and deduplicates repeated flowchart imports", async () => {
    const store = createTestStore();
    const env = makeEnv("secret-123");
    const authHeaders = {
      Authorization: "Bearer secret-123",
      "Content-Type": "application/json",
    };

    const board = await store.createBoard("Mermaid REST");

    // Sequence diagram -> shapes (previously rejected with 400 by parseMermaidFlowchart)
    const seqRes = await handleWorkerRequest(
      new Request(`http://localhost/api/boards/${board.id}/mermaid`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          mode: "shapes",
          code: "sequenceDiagram\n  Client->>Worker: Request\n  Worker-->>Client: Response",
        }),
      }),
      env,
      store,
    );
    expect(seqRes.status).toBe(200);

    // Flowchart twice with replace=false should keep both sets of nodes
    await handleWorkerRequest(
      new Request(`http://localhost/api/boards/${board.id}/mermaid`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          mode: "shapes",
          replace: false,
          code: "flowchart LR\n  A[One] --> B[Two]",
        }),
      }),
      env,
      store,
    );
    const secondRes = await handleWorkerRequest(
      new Request(`http://localhost/api/boards/${board.id}/mermaid`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          mode: "shapes",
          replace: false,
          code: "flowchart LR\n  A[Three] --> B[Four]",
        }),
      }),
      env,
      store,
    );
    expect(secondRes.status).toBe(200);
    const { board: updated } = (await secondRes.json()) as { board: BoardSnapshot };
    const labels = updated.elements.map((e) => e.label).filter(Boolean);
    expect(labels).toContain("One");
    expect(labels).toContain("Two");
    expect(labels).toContain("Three");
    expect(labels).toContain("Four");
  });
});
