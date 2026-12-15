import { z } from "zod";
import { buildMermaidImportElements } from "../shared/mermaid";
import { BoardOpSchema, type BoardOp } from "../shared/ops";
import { BackgroundStyleSchema } from "../shared/schema";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  checkLoginRateLimit,
  clearLoginFailures,
  createSessionToken,
  getOwnerAuthMethod,
  isAuthConfigured,
  parseCookie,
  recordLoginFailure,
  SESSION_COOKIE_NAME,
  unauthorizedResponse,
  verifySecretToken,
} from "./auth";
import type { Env } from "./env";
import { handleMcpRequest } from "./mcp";
import type { BoardStore } from "./store";

const CreateBoardBody = z.object({
  title: z.string().min(1).max(160).optional(),
});

const ForkBoardBody = z.object({
  title: z.string().trim().min(1).max(160).optional(),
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

function badRequest(error: z.ZodError, fallback = "Invalid body"): Response {
  return Response.json({ error: error.issues[0]?.message ?? fallback }, { status: 400 });
}

function getClientIp(request: Request): string {
  return (
    request.headers.get("CF-Connecting-IP") ??
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ??
    "local"
  );
}

function checkSameOrigin(request: Request, url: URL): Response | null {
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) {
    return Response.json({ error: "Cross-origin request forbidden" }, { status: 403 });
  }
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite === "cross-site") {
    return Response.json({ error: "Cross-site request forbidden" }, { status: 403 });
  }
  return null;
}

function checkCookieCsrf(request: Request, url: URL, expectsJsonBody: boolean): Response | null {
  const originErr = checkSameOrigin(request, url);
  if (originErr) return originErr;
  if (expectsJsonBody) {
    const contentType = request.headers.get("Content-Type")?.toLowerCase() ?? "";
    if (!contentType.includes("application/json")) {
      return Response.json(
        { error: "CSRF protection: JSON Content-Type required" },
        { status: 403 },
      );
    }
  }
  return null;
}

function withSecurityHeaders(response: Response): Response {
  if (response.status === 101 || response.webSocket) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Frame-Options", "DENY");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function forwardBoardSocket(
  request: Request,
  env: Env,
  boardId: string,
  role: "owner" | "viewer",
): Promise<Response> {
  const internalUrl = new URL(request.url);
  const clientId = internalUrl.searchParams.get("clientId") ?? crypto.randomUUID().slice(0, 8);
  internalUrl.searchParams.set("role", role);
  internalUrl.searchParams.set("clientId", clientId);
  const stub = env.BOARD_DO.get(env.BOARD_DO.idFromName(boardId));
  return stub.fetch(new Request(internalUrl.toString(), request));
}

export async function handleWorkerRequest(
  request: Request,
  env: Env,
  store: BoardStore,
): Promise<Response> {
  return withSecurityHeaders(await routeRequest(request, env, store));
}

async function routeRequest(
  request: Request,
  env: Env,
  store: BoardStore,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const isMutating = request.method !== "GET" && request.method !== "HEAD" && request.method !== "OPTIONS";

  const authenticateOwner = async () => {
    const hasCookie = parseCookie(request.headers.get("Cookie"), SESSION_COOKIE_NAME) !== null;
    const epoch = hasCookie && store.getSessionEpoch ? await store.getSessionEpoch() : 0;
    return getOwnerAuthMethod(request, env, epoch);
  };

  if (path === "/api/health" && request.method === "GET") {
    return Response.json({ ok: true });
  }

  if (path === "/api/auth/status" && request.method === "GET") {
    return Response.json({
      configured: isAuthConfigured(env),
      authenticated: (await authenticateOwner()) !== null,
    });
  }

  if (path === "/api/auth/login" && request.method === "POST") {
    const csrfErr = checkSameOrigin(request, url);
    if (csrfErr) return csrfErr;
    if (!isAuthConfigured(env)) {
      return unauthorizedResponse(env);
    }
    const clientIp = getClientIp(request);
    const rate = checkLoginRateLimit(clientIp);
    if (!rate.allowed) {
      return Response.json(
        { error: "Too many failed login attempts. Try again later." },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        },
      );
    }
    const body = (await readJsonBody(request)) as { token?: unknown } | null;
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    if (!token || !(await verifySecretToken(token, env))) {
      recordLoginFailure(clientIp);
      return Response.json({ error: "Invalid access token" }, { status: 401 });
    }
    clearLoginFailures(clientIp);
    const epoch = store.getSessionEpoch ? await store.getSessionEpoch() : 0;
    const session = await createSessionToken(env.ZDRAW_TOKEN!, epoch);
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
    const csrfErr = checkSameOrigin(request, url);
    if (csrfErr) return csrfErr;
    const authMethod = await authenticateOwner();
    if (authMethod !== null && store.bumpSessionEpoch) {
      await store.bumpSessionEpoch();
    }
    return Response.json(
      { ok: true },
      {
        headers: {
          "Set-Cookie": buildClearSessionCookie(request.url),
        },
      },
    );
  }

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
    return forwardBoardSocket(request, env, boardId, "viewer");
  }

  if (path === "/mcp") {
    const authMethod = await authenticateOwner();
    if (!authMethod) {
      return unauthorizedResponse(env);
    }
    if (authMethod === "cookie" && isMutating) {
      const csrfErr = checkCookieCsrf(request, url, true);
      if (csrfErr) return csrfErr;
    }
    return handleMcpRequest(request, store);
  }

  // Owner WebSocket (auth required, role strictly forced to owner)
  const wsBoardMatch = path.match(/^\/ws\/boards\/([a-zA-Z0-9_-]+)$/);
  if (wsBoardMatch) {
    const authMethod = await authenticateOwner();
    if (!authMethod) {
      return unauthorizedResponse(env);
    }
    if (authMethod === "cookie") {
      const originErr = checkSameOrigin(request, url);
      if (originErr) return originErr;
    }
    return forwardBoardSocket(request, env, wsBoardMatch[1]!, "owner");
  }

  if (path.startsWith("/api/")) {
    const authMethod = await authenticateOwner();
    if (!authMethod) {
      return unauthorizedResponse(env);
    }
    if (authMethod === "cookie" && isMutating) {
      const csrfErr = checkCookieCsrf(request, url, request.method !== "DELETE");
      if (csrfErr) return csrfErr;
    }

    if (path === "/api/boards" && request.method === "GET") {
      const boards = await store.listBoards();
      return Response.json({ boards });
    }

    if (path === "/api/boards" && request.method === "POST") {
      const parsed = CreateBoardBody.safeParse((await readJsonBody(request)) ?? {});
      if (!parsed.success) return badRequest(parsed.error);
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
        if (!parsed.success) return badRequest(parsed.error);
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
      if (!parsed.success) return badRequest(parsed.error, "Invalid ops");
      const board = await store.applyOps(
        opsMatch[1]!,
        parsed.data.ops,
        parsed.data.source,
        parsed.data.clientId,
      );
      if (!board) return Response.json({ error: "Board not found" }, { status: 404 });
      return Response.json({ board });
    }

    const shareToggleMatch = path.match(/^\/api\/boards\/([a-zA-Z0-9_-]+)\/share$/);
    if (shareToggleMatch && request.method === "POST") {
      const parsed = ShareBody.safeParse(await readJsonBody(request));
      if (!parsed.success) return badRequest(parsed.error);
      const board = await store.setShareToken(shareToggleMatch[1]!, parsed.data.enabled);
      if (!board) return Response.json({ error: "Board not found" }, { status: 404 });
      return Response.json({ board, shareToken: board.shareToken });
    }

    const forkMatch = path.match(/^\/api\/boards\/([a-zA-Z0-9_-]+)\/fork$/);
    if (forkMatch && request.method === "POST") {
      const parsed = ForkBoardBody.safeParse((await readJsonBody(request)) ?? {});
      if (!parsed.success) return badRequest(parsed.error);
      const board = await store.forkBoard(forkMatch[1]!, parsed.data.title);
      if (!board) return Response.json({ error: "Board not found" }, { status: 404 });
      return Response.json({ board }, { status: 201 });
    }

    const mermaidMatch = path.match(/^\/api\/boards\/([a-zA-Z0-9_-]+)\/mermaid$/);
    if (mermaidMatch && request.method === "POST") {
      const boardId = mermaidMatch[1]!;
      const parsed = MermaidBody.safeParse(await readJsonBody(request));
      if (!parsed.success) return badRequest(parsed.error);

      const existing = await store.getBoard(boardId);
      if (!existing) {
        return Response.json({ error: "Board not found" }, { status: 404 });
      }

      const existingIds = parsed.data.replace
        ? undefined
        : new Set(existing.elements.map((e) => e.id));
      const built = buildMermaidImportElements(parsed.data.code, {
        mode: parsed.data.mode,
        origin: { x: parsed.data.x, y: parsed.data.y },
        existingIds,
      });
      if (!built.ok) {
        return Response.json({ error: built.error }, { status: 400 });
      }

      const op: BoardOp = parsed.data.replace
        ? { op: "replace_all", elements: built.elements }
        : { op: "upsert", elements: built.elements };
      const board = await store.applyOps(boardId, [op], "user");
      if (!board) return Response.json({ error: "Board not found" }, { status: 404 });
      return Response.json({ board });
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  }

  if (env.ASSETS) {
    return env.ASSETS.fetch(request);
  }
  return new Response("Not found", { status: 404 });
}
