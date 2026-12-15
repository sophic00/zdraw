import { describe, expect, it } from "vitest";
import { applyOps, type BoardOp } from "../shared/ops";
import {
  type BackgroundStyle,
  type BoardSnapshot,
  type BoardSummary,
  type CanvasElement,
  createElement,
  defaultForkTitle,
} from "../shared/schema";
import { resetLoginRateLimiter } from "../worker/auth";
import type { Env } from "../worker/env";
import { handleWorkerRequest } from "../worker/router";
import type { BoardStore } from "../worker/store";

function createTestStore(): BoardStore {
  const boards = new Map<string, BoardSnapshot>();
  let seq = 1;
  let sessionEpoch = 0;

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
    async getSessionEpoch() {
      return sessionEpoch;
    },
    async bumpSessionEpoch() {
      sessionEpoch += 1;
      return sessionEpoch;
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

  it("handles malformed cookies without 500, revokes sessions on logout, enforces CSRF and rate limits, and sets security headers", async () => {
    resetLoginRateLimiter();
    const store = createTestStore();
    const env = makeEnv("secret-123");

    // Malformed percent-encoded cookie must not throw URIError / 500
    const badCookieRes = await handleWorkerRequest(
      new Request("https://zdraw.example/api/auth/status", {
        headers: { Cookie: "zdraw_session=%E0%A4%A" },
      }),
      env,
      store,
    );
    expect(badCookieRes.status).toBe(200);
    expect(await badCookieRes.json()).toEqual({ configured: true, authenticated: false });
    expect(badCookieRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(badCookieRes.headers.get("X-Frame-Options")).toBe("DENY");
    expect(badCookieRes.headers.get("Referrer-Policy")).toBe("no-referrer");

    const loginRes = await handleWorkerRequest(
      new Request("https://zdraw.example/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4" },
        body: JSON.stringify({ token: "secret-123" }),
      }),
      env,
      store,
    );
    expect(loginRes.status).toBe(200);
    const cookiePair = (loginRes.headers.get("Set-Cookie") ?? "").split(";")[0]!;

    // Cross-origin and non-JSON cookie mutations must be blocked by CSRF check
    const crossOriginRes = await handleWorkerRequest(
      new Request("https://zdraw.example/api/boards", {
        method: "POST",
        headers: {
          Cookie: cookiePair,
          Origin: "https://evil.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ title: "CSRF" }),
      }),
      env,
      store,
    );
    expect(crossOriginRes.status).toBe(403);

    const textPlainRes = await handleWorkerRequest(
      new Request("https://zdraw.example/api/boards", {
        method: "POST",
        headers: {
          Cookie: cookiePair,
          "Content-Type": "text/plain",
        },
        body: JSON.stringify({ title: "CSRF" }),
      }),
      env,
      store,
    );
    expect(textPlainRes.status).toBe(403);

    // Logout bumps session epoch -> old cookie is rejected server-side
    const logoutRes = await handleWorkerRequest(
      new Request("https://zdraw.example/api/auth/logout", {
        method: "POST",
        headers: { Cookie: cookiePair },
      }),
      env,
      store,
    );
    expect(logoutRes.status).toBe(200);

    const afterLogoutRes = await handleWorkerRequest(
      new Request("https://zdraw.example/api/boards", {
        headers: { Cookie: cookiePair },
      }),
      env,
      store,
    );
    expect(afterLogoutRes.status).toBe(401);

    // Login rate limiter returns 429 after 10 failures from the same IP
    for (let i = 0; i < 10; i++) {
      const bad = await handleWorkerRequest(
        new Request("https://zdraw.example/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": "9.8.7.6" },
          body: JSON.stringify({ token: "wrong" }),
        }),
        env,
        store,
      );
      expect(bad.status).toBe(401);
    }
    const throttled = await handleWorkerRequest(
      new Request("https://zdraw.example/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "9.8.7.6" },
        body: JSON.stringify({ token: "secret-123" }),
      }),
      env,
      store,
    );
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get("Retry-After")).toBeTruthy();
    resetLoginRateLimiter();
  });

  it("forks a board into an independent copy via POST /api/boards/:id/fork", async () => {
    resetLoginRateLimiter();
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
    const cookiePair = (loginRes.headers.get("Set-Cookie") ?? "").split(";")[0]!;
    const authHeaders = { Authorization: "Bearer secret-123", "Content-Type": "application/json" };

    const source = await store.createBoard(
      "Architecture",
      [createElement({ id: "box_1", type: "rectangle", x: 20, y: 30, label: "Gateway" })],
      "grid",
    );
    await store.setShareToken(source.id, true);

    const unauth = await handleWorkerRequest(
      new Request(`https://zdraw.example/api/boards/${source.id}/fork`, { method: "POST" }),
      env,
      store,
    );
    expect(unauth.status).toBe(401);

    const csrf = await handleWorkerRequest(
      new Request(`https://zdraw.example/api/boards/${source.id}/fork`, {
        method: "POST",
        headers: {
          Cookie: cookiePair,
          Origin: "https://evil.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      }),
      env,
      store,
    );
    expect(csrf.status).toBe(403);

    const missing = await handleWorkerRequest(
      new Request("https://zdraw.example/api/boards/brd_missing/fork", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({}),
      }),
      env,
      store,
    );
    expect(missing.status).toBe(404);

    const badTitle = await handleWorkerRequest(
      new Request(`https://zdraw.example/api/boards/${source.id}/fork`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ title: "   " }),
      }),
      env,
      store,
    );
    expect(badTitle.status).toBe(400);

    const forkRes = await handleWorkerRequest(
      new Request(`https://zdraw.example/api/boards/${source.id}/fork`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({}),
      }),
      env,
      store,
    );
    expect(forkRes.status).toBe(201);
    const { board: fork1 } = (await forkRes.json()) as { board: BoardSnapshot };
    expect(fork1.id).not.toBe(source.id);
    expect(fork1.title).toBe("Architecture (Copy)");
    expect(fork1.background).toBe("grid");
    expect(fork1.shareToken).toBeNull();
    expect(fork1.elements).toEqual(source.elements);

    const fork2Res = await handleWorkerRequest(
      new Request(`https://zdraw.example/api/boards/${fork1.id}/fork`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({}),
      }),
      env,
      store,
    );
    expect(fork2Res.status).toBe(201);
    const { board: fork2 } = (await fork2Res.json()) as { board: BoardSnapshot };
    expect(fork2.title).toBe("Architecture (Copy 2)");

    const customRes = await handleWorkerRequest(
      new Request(`https://zdraw.example/api/boards/${source.id}/fork`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ title: "Custom Fork" }),
      }),
      env,
      store,
    );
    expect(customRes.status).toBe(201);
    const { board: customFork } = (await customRes.json()) as { board: BoardSnapshot };
    expect(customFork.title).toBe("Custom Fork");

    await store.applyOps(fork1.id, [{ op: "patch", id: "box_1", changes: { label: "Modified" } }], "user");
    const refreshedSource = await store.getBoard(source.id);
    expect(refreshedSource?.elements[0]?.label).toBe("Gateway");

    await store.deleteBoard(fork1.id);
    expect(await store.getBoard(source.id)).not.toBeNull();
  });
});
