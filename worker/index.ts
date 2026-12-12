import { render as renderPele } from "pele";
import { z } from "zod";
import { parseMermaidFlowchart } from "../shared/mermaid";
import { BoardOpSchema, type BoardOp } from "../shared/ops";
import { BackgroundStyleSchema, createElement, type CanvasElement } from "../shared/schema";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  createSessionToken,
  isAuthConfigured,
  isOwnerAuthorized,
  unauthorizedResponse,
  verifySecretToken,
} from "./auth";
import { BoardDO } from "./board-do";
import { BoardDirectoryDO } from "./directory-do";
import type { Env } from "./env";
import { handleMcpRequest } from "./mcp";
import { createWorkerBoardStore } from "./store";

export { BoardDO, BoardDirectoryDO };

const CreateBoardBody = z.object({
  title: z.string().min(1).max(160).optional(),
});

const PatchBoardBody = z.object({
  title: z.string().min(1).max(160).optional(),
  background: BackgroundStyleSchema.optional(),
});

const OpsBody = z.object({
  ops: z.array(BoardOpSchema).min(1).max(1000),
  source: z.enum(["user", "agent"]).default("agent"),
  clientId: z.string().max(128).optional(),
});

const ShareBody = z.object({
  enabled: z.boolean(),
});

const MermaidBody = z.object({
  code: z.string().min(1).max(32000),
  mode: z.enum(["shapes", "block"]).default("shapes"),
  x: z.number().finite().default(100),
  y: z.number().finite().default(100),
  replace: z.boolean().default(false),
});

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const store = createWorkerBoardStore(env);

    // Health check
    if (path === "/api/health" && request.method === "GET") {
      return Response.json({ ok: true });
    }

    // Auth endpoints
    if (path === "/api/auth/status" && request.method === "GET") {
      return Response.json({
        configured: isAuthConfigured(env),
        authenticated: await isOwnerAuthorized(request, env),
      });
    }

    if (path === "/api/auth/login" && request.method === "POST") {
      if (!isAuthConfigured(env)) {
        return unauthorizedResponse(env);
      }
      const body = (await readJsonBody(request)) as { token?: unknown } | null;
      const token = typeof body?.token === "string" ? body.token.trim() : "";
      if (!token || !(await verifySecretToken(token, env))) {
        return Response.json({ error: "Invalid access token" }, { status: 401 });
      }
      const session = await createSessionToken(env.ZDRAW_TOKEN!);
      return Response.json(
        { ok: true },
        {
          headers: {
            "Set-Cookie": buildSessionCookie(session, request.url),
          },
        },
      );
    }

    if (path === "/api/auth/logout" && request.method === "POST") {
      return Response.json(
        { ok: true },
        {
          headers: {
            "Set-Cookie": buildClearSessionCookie(request.url),
          },
        },
      );
    }

    // Public read-only share snapshot
    const shareMatch = path.match(/^\/api\/share\/([a-zA-Z0-9_-]+)$/);
    if (shareMatch && request.method === "GET") {
      const board = await store.getBoardByShareToken(shareMatch[1]!);
      if (!board) {
        return Response.json({ error: "Share link not found" }, { status: 404 });
      }
      return Response.json({ board, role: "viewer" });
    }

    // Public read-only share WebSocket (role strictly forced to viewer)
    const wsShareMatch = path.match(/^\/ws\/share\/([a-zA-Z0-9_-]+)$/);
    if (wsShareMatch) {
      const boardId = await store.resolveShareToken(wsShareMatch[1]!);
      if (!boardId) {
        return new Response("Share link not found", { status: 404 });
      }
      const clientId = url.searchParams.get("clientId") ?? crypto.randomUUID().slice(0, 8);
      const stub = env.BOARD_DO.get(env.BOARD_DO.idFromName(boardId));
      const internalUrl = new URL(request.url);
      internalUrl.searchParams.set("role", "viewer");
      internalUrl.searchParams.set("clientId", clientId);
      return stub.fetch(new Request(internalUrl.toString(), request));
    }

    // MCP endpoint (owner Bearer token or session cookie required)
    if (path === "/mcp") {
      if (!(await isOwnerAuthorized(request, env))) {
        return unauthorizedResponse(env);
      }
      return handleMcpRequest(request, store);
    }

    // Owner WebSocket (auth required, role strictly forced to owner)
    const wsBoardMatch = path.match(/^\/ws\/boards\/([a-zA-Z0-9_-]+)$/);
    if (wsBoardMatch) {
      if (!(await isOwnerAuthorized(request, env))) {
        return unauthorizedResponse(env);
      }
      const boardId = wsBoardMatch[1]!;
      const clientId = url.searchParams.get("clientId") ?? crypto.randomUUID().slice(0, 8);
      const stub = env.BOARD_DO.get(env.BOARD_DO.idFromName(boardId));
      const internalUrl = new URL(request.url);
      internalUrl.searchParams.set("role", "owner");
      internalUrl.searchParams.set("clientId", clientId);
      return stub.fetch(new Request(internalUrl.toString(), request));
    }

    // Protected /api/* routes
    if (path.startsWith("/api/")) {
      if (!(await isOwnerAuthorized(request, env))) {
        return unauthorizedResponse(env);
      }

      if (path === "/api/boards" && request.method === "GET") {
        const boards = await store.listBoards();
        return Response.json({ boards });
      }

      if (path === "/api/boards" && request.method === "POST") {
        const parsed = CreateBoardBody.safeParse((await readJsonBody(request)) ?? {});
        if (!parsed.success) {
          return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid body" }, { status: 400 });
        }
        const board = await store.createBoard(parsed.data.title ?? "Untitled Board");
        return Response.json({ board }, { status: 201 });
      }

      const boardMatch = path.match(/^\/api\/boards\/([a-zA-Z0-9_-]+)$/);
      if (boardMatch) {
        const boardId = boardMatch[1]!;
        if (request.method === "GET") {
          const board = await store.getBoard(boardId);
          if (!board) return Response.json({ error: "Board not found" }, { status: 404 });
          return Response.json({ board });
        }
        if (request.method === "PATCH") {
          const parsed = PatchBoardBody.safeParse(await readJsonBody(request));
          if (!parsed.success) {
            return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid body" }, { status: 400 });
          }
          const board = await store.applyOps(
            boardId,
            [
              {
                op: "set_meta",
                title: parsed.data.title,
                background: parsed.data.background,
              },
            ],
            "user",
          );
          if (!board) return Response.json({ error: "Board not found" }, { status: 404 });
          return Response.json({ board });
        }
        if (request.method === "DELETE") {
          const deleted = await store.deleteBoard(boardId);
          if (!deleted) return Response.json({ error: "Board not found" }, { status: 404 });
          return Response.json({ ok: true });
        }
      }

      const opsMatch = path.match(/^\/api\/boards\/([a-zA-Z0-9_-]+)\/ops$/);
      if (opsMatch && request.method === "POST") {
        const parsed = OpsBody.safeParse(await readJsonBody(request));
        if (!parsed.success) {
          return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid ops" }, { status: 400 });
        }
        const board = await store.applyOps(
          opsMatch[1]!,
          parsed.data.ops as BoardOp[],
          parsed.data.source,
          parsed.data.clientId,
        );
        if (!board) return Response.json({ error: "Board not found" }, { status: 404 });
        return Response.json({ board });
      }

      const shareToggleMatch = path.match(/^\/api\/boards\/([a-zA-Z0-9_-]+)\/share$/);
      if (shareToggleMatch && request.method === "POST") {
        const parsed = ShareBody.safeParse(await readJsonBody(request));
        if (!parsed.success) {
          return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid body" }, { status: 400 });
        }
        const board = await store.setShareToken(shareToggleMatch[1]!, parsed.data.enabled);
        if (!board) return Response.json({ error: "Board not found" }, { status: 404 });
        return Response.json({ board, shareToken: board.shareToken });
      }

      const mermaidMatch = path.match(/^\/api\/boards\/([a-zA-Z0-9_-]+)\/mermaid$/);
      if (mermaidMatch && request.method === "POST") {
        const parsed = MermaidBody.safeParse(await readJsonBody(request));
        if (!parsed.success) {
          return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid body" }, { status: 400 });
        }

        let elements: CanvasElement[];
        if (parsed.data.mode === "shapes") {
          const res = parseMermaidFlowchart(parsed.data.code, {
            origin: { x: parsed.data.x, y: parsed.data.y },
          });
          if (!res.ok) {
            return Response.json({ error: res.error }, { status: 400 });
          }
          elements = res.elements;
        } else {
          let width = 480;
          let height = 320;
          try {
            const rendered = renderPele(parsed.data.code);
            width = Math.max(240, Math.ceil(rendered.width) + 24);
            height = Math.max(160, Math.ceil(rendered.height) + 24);
          } catch (err) {
            return Response.json(
              { error: err instanceof Error ? err.message : "Invalid Mermaid syntax" },
              { status: 400 },
            );
          }
          elements = [
            createElement({
              type: "mermaid",
              x: parsed.data.x,
              y: parsed.data.y,
              width,
              height,
              code: parsed.data.code,
            }),
          ];
        }

        const op: BoardOp = parsed.data.replace
          ? { op: "replace_all", elements }
          : { op: "upsert", elements };
        const board = await store.applyOps(mermaidMatch[1]!, [op], "user");
        if (!board) return Response.json({ error: "Board not found" }, { status: 404 });
        return Response.json({ board });
      }

      return Response.json({ error: "Not found" }, { status: 404 });
    }

    // Serve SPA assets
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not found", { status: 404 });
  },
};
