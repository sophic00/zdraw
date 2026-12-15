import { DurableObject } from "cloudflare:workers";
import { applyOps, BoardOpSchema, sortElementsDeterministic, type BoardOp } from "../shared/ops";
import {
  type BackgroundStyle,
  type BoardSnapshot,
  type CanvasElement,
  CanvasElementSchema,
  migrateLegacyElementStyle,
} from "../shared/schema";
import type { Env } from "./env";

const CURRENT_STYLE_VERSION = "2";
const DIRECTORY_SYNC_INTERVAL_MS = 15_000;

interface SocketAttachment {
  role: "owner" | "viewer";
  clientId: string;
}

type MetaRow = {
  key: string;
  value: string;
};

type ElementRow = {
  id: string;
  z_index: number;
  data: string;
};

export class BoardDO extends DurableObject<Env> {
  private lastDirectorySyncAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS elements (
        id TEXT PRIMARY KEY,
        z_index INTEGER NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_elements_z ON elements(z_index, id);
    `);
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'),
    );
  }

  private readMetaMap(): Map<string, string> {
    const rows = this.ctx.storage.sql.exec<MetaRow>("SELECT key, value FROM meta").toArray();
    const map = new Map<string, string>();
    for (const row of rows) {
      map.set(row.key, row.value);
    }
    return map;
  }

  private writeMeta(entries: Record<string, string | null>): void {
    for (const [key, value] of Object.entries(entries)) {
      if (value === null) {
        this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = ?", key);
      } else {
        this.ctx.storage.sql.exec(
          "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          key,
          value,
        );
      }
    }
  }

  private readElements(): CanvasElement[] {
    const rows = this.ctx.storage.sql
      .exec<ElementRow>("SELECT id, z_index, data FROM elements ORDER BY z_index ASC, id ASC")
      .toArray();
    const elements: CanvasElement[] = [];
    for (const row of rows) {
      try {
        const parsed = CanvasElementSchema.safeParse(JSON.parse(row.data));
        if (parsed.success) {
          elements.push(parsed.data);
        }
      } catch {
        // Ignore corrupt row rather than crashing entire board
      }
    }
    return sortElementsDeterministic(elements);
  }

  private ensureStyleMigration(meta: Map<string, string>): void {
    if (!meta.has("id") || meta.get("styleVersion") === CURRENT_STYLE_VERSION) {
      return;
    }

    this.ctx.storage.transactionSync(() => {
      const rows = this.ctx.storage.sql
        .exec<{ id: string; data: string }>("SELECT id, data FROM elements")
        .toArray();

      for (const row of rows) {
        try {
          const parsed = CanvasElementSchema.safeParse(JSON.parse(row.data));
          if (!parsed.success) continue;
          const { element: el, changed } = migrateLegacyElementStyle(parsed.data);

          if (changed) {
            this.ctx.storage.sql.exec(
              "UPDATE elements SET data = ? WHERE id = ?",
              JSON.stringify(el),
              row.id,
            );
          }
        } catch {
          // Ignore corrupt row
        }
      }

      this.writeMeta({ styleVersion: CURRENT_STYLE_VERSION });
      meta.set("styleVersion", CURRENT_STYLE_VERSION);
    });
  }

  private readSnapshotSync(): BoardSnapshot | null {
    const meta = this.readMetaMap();
    const id = meta.get("id");
    if (!id) return null;
    this.ensureStyleMigration(meta);
    const now = Date.now();
    const backgroundRaw = meta.get("background");
    const background: BackgroundStyle =
      backgroundRaw === "grid" || backgroundRaw === "none" ? backgroundRaw : "dots";
    return {
      id,
      title: meta.get("title") ?? "Untitled Board",
      background,
      shareToken: meta.get("shareToken") ?? null,
      version: Number(meta.get("version")) || 0,
      createdAt: Number(meta.get("createdAt")) || now,
      updatedAt: Number(meta.get("updatedAt")) || now,
      elements: this.readElements(),
    };
  }

  private async syncDirectory(snapshot: BoardSnapshot): Promise<void> {
    const dirId = this.env.BOARD_DIRECTORY.idFromName("global");
    const dir = this.env.BOARD_DIRECTORY.get(dirId);
    await dir.upsertBoardMeta({
      id: snapshot.id,
      title: snapshot.title,
      shareToken: snapshot.shareToken,
      elementCount: snapshot.elements.length,
      createdAt: snapshot.createdAt,
      updatedAt: snapshot.updatedAt,
    });
    this.lastDirectorySyncAt = Date.now();
  }

  private broadcast(payload: unknown, excludeClientId?: string): void {
    const message = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        if (excludeClientId) {
          const att = ws.deserializeAttachment() as SocketAttachment | null;
          if (att?.clientId === excludeClientId) continue;
        }
        ws.send(message);
      } catch {
        // Ignore stale socket
      }
    }
  }

  async initBoard(
    id: string,
    title = "Untitled Board",
    initialElements: CanvasElement[] = [],
    background: BackgroundStyle = "dots",
  ): Promise<BoardSnapshot> {
    const existing = this.readSnapshotSync();
    if (existing) return existing;

    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.writeMeta({
        id,
        title,
        background,
        shareToken: null,
        version: "1",
        styleVersion: CURRENT_STYLE_VERSION,
        createdAt: String(now),
        updatedAt: String(now),
      });
      for (const el of initialElements) {
        this.ctx.storage.sql.exec(
          "INSERT INTO elements (id, z_index, data) VALUES (?, ?, ?)",
          el.id,
          el.zIndex,
          JSON.stringify(el),
        );
      }
    });

    const snapshot = this.readSnapshotSync()!;
    await this.syncDirectory(snapshot);
    return snapshot;
  }

  async getSnapshot(): Promise<BoardSnapshot | null> {
    return this.readSnapshotSync();
  }

  async applyMutation(
    ops: BoardOp[],
    source: "user" | "agent",
    clientId?: string,
  ): Promise<BoardSnapshot | null> {
    const snapshot = this.readSnapshotSync();
    if (!snapshot) {
      return null;
    }

    const next = applyOps(snapshot, ops);

    const nextVersion = snapshot.version + 1;
    const now = Date.now();

    const prevMap = new Map(snapshot.elements.map((el) => [el.id, el]));
    const nextMap = new Map(next.elements.map((el) => [el.id, el]));

    this.ctx.storage.transactionSync(() => {
      this.writeMeta({
        title: next.title,
        background: next.background,
        version: String(nextVersion),
        updatedAt: String(now),
      });

      if (next.elements.length === 0 && prevMap.size > 0) {
        this.ctx.storage.sql.exec("DELETE FROM elements");
        return;
      }

      for (const id of prevMap.keys()) {
        if (!nextMap.has(id)) {
          this.ctx.storage.sql.exec("DELETE FROM elements WHERE id = ?", id);
        }
      }

      for (const [id, el] of nextMap.entries()) {
        const prev = prevMap.get(id);
        if (prev === el) continue;
        const data = JSON.stringify(el);
        if (prev && JSON.stringify(prev) === data) continue;
        this.ctx.storage.sql.exec(
          "INSERT INTO elements (id, z_index, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET z_index = excluded.z_index, data = excluded.data",
          el.id,
          el.zIndex,
          data,
        );
      }
    });

    const updated: BoardSnapshot = {
      ...snapshot,
      title: next.title,
      background: next.background,
      version: nextVersion,
      updatedAt: now,
      elements: next.elements,
    };

    const metaChanged =
      updated.title !== snapshot.title || updated.elements.length !== snapshot.elements.length;
    if (metaChanged || now - this.lastDirectorySyncAt >= DIRECTORY_SYNC_INTERVAL_MS) {
      await this.syncDirectory(updated);
    }

    this.broadcast(
      {
        type: "ops",
        version: updated.version,
        updatedAt: updated.updatedAt,
        ops,
        source,
        clientId,
        title: updated.title,
        background: updated.background,
      },
      source === "user" ? clientId : undefined,
    );

    return updated;
  }

  async setShareToken(token: string | null): Promise<BoardSnapshot | null> {
    const snapshot = this.readSnapshotSync();
    if (!snapshot) return null;
    const now = Date.now();
    this.writeMeta({
      shareToken: token,
      updatedAt: String(now),
    });
    const updated: BoardSnapshot = {
      ...snapshot,
      shareToken: token,
      updatedAt: now,
    };
    await this.syncDirectory(updated);
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att?.role === "viewer") {
        try {
          ws.close(1008, token ? "Share link rotated" : "Share link revoked");
        } catch {
          // Already closed
        }
      }
    }
    return updated;
  }

  async destroyBoard(fallbackBoardId?: string): Promise<boolean> {
    const meta = this.readMetaMap();
    const id = meta.get("id");
    if (!id) {
      if (fallbackBoardId) {
        const dirId = this.env.BOARD_DIRECTORY.idFromName("global");
        await this.env.BOARD_DIRECTORY.get(dirId).deleteBoard(fallbackBoardId);
      }
      return false;
    }
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1000, "Board deleted");
      } catch {}
    }
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM elements");
      this.ctx.storage.sql.exec("DELETE FROM meta");
    });
    const dirId = this.env.BOARD_DIRECTORY.idFromName("global");
    await this.env.BOARD_DIRECTORY.get(dirId).deleteBoard(id);
    return true;
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const url = new URL(request.url);
    const role = url.searchParams.get("role") === "viewer" ? "viewer" : "owner";
    const clientId = url.searchParams.get("clientId") || crypto.randomUUID().slice(0, 8);
    const snapshot = this.readSnapshotSync();
    if (!snapshot) {
      return new Response("Board not found", { status: 404 });
    }

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role, clientId } satisfies SocketAttachment);

    server.send(
      JSON.stringify({
        type: "snapshot",
        board: snapshot,
        role,
      }),
    );

    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    let payload: unknown;
    try {
      payload = JSON.parse(message);
    } catch {
      ws.send(JSON.stringify({ type: "error", message: "Invalid JSON message" }));
      return;
    }

    if (!payload || typeof payload !== "object") return;
    const msg = payload as Record<string, unknown>;

    if (msg.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" }));
      return;
    }

    const att = (ws.deserializeAttachment() as SocketAttachment | null) ?? {
      role: "viewer",
      clientId: "unknown",
    };

    if (msg.type === "ops") {
      if (att.role !== "owner") {
        ws.send(JSON.stringify({ type: "error", message: "Read-only share link cannot edit" }));
        return;
      }
      const opsRaw = msg.ops;
      if (!Array.isArray(opsRaw)) {
        ws.send(JSON.stringify({ type: "error", message: "ops must be an array" }));
        return;
      }
      const ops: BoardOp[] = [];
      for (const item of opsRaw) {
        const parsed = BoardOpSchema.safeParse(item);
        if (!parsed.success) {
          ws.send(
            JSON.stringify({
              type: "error",
              message: `Invalid op: ${parsed.error.issues[0]?.message ?? "validation failed"}`,
            }),
          );
          return;
        }
        ops.push(parsed.data);
      }

      const updated = await this.applyMutation(ops, "user", att.clientId);
      if (!updated) {
        ws.send(JSON.stringify({ type: "error", message: "Board not found" }));
        return;
      }
      ws.send(JSON.stringify({ type: "ack", version: updated.version }));
    }
  }

  override async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
  ): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // Already closed
    }
  }
}
