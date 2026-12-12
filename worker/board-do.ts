import { DurableObject } from "cloudflare:workers";
import { applyOps, BoardOpSchema, sortElementsDeterministic, type BoardOp } from "../shared/ops";
import {
  type BackgroundStyle,
  type BoardSnapshot,
  type CanvasElement,
  CanvasElementSchema,
} from "../shared/schema";
import type { Env } from "./env";

const CURRENT_STYLE_VERSION = "2";

interface SocketAttachment {
  role: "owner" | "viewer";
  clientId: string;
}

interface MetaRow {
  key: string;
  value: string;
}

interface ElementRow {
  id: string;
  z_index: number;
  data: string;
}

export class BoardDO extends DurableObject<Env> {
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
  }

  private readMetaMap(): Map<string, string> {
    const rows = this.ctx.storage.sql
      .exec("SELECT key, value FROM meta")
      .toArray() as unknown as MetaRow[];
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
      .exec("SELECT id, z_index, data FROM elements ORDER BY z_index ASC, id ASC")
      .toArray() as unknown as ElementRow[];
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
        .exec("SELECT id, data FROM elements")
        .toArray() as unknown as Array<{ id: string; data: string }>;

      for (const row of rows) {
        try {
          const parsed = CanvasElementSchema.safeParse(JSON.parse(row.data));
          if (!parsed.success) continue;
          const el = { ...parsed.data };
          let changed = false;

          if (el.fontFamily === "sans") {
            el.fontFamily = "hand";
            changed = true;
          }
          if (el.type === "frame" && el.roughness === 0) {
            el.roughness = 1.0;
            changed = true;
          } else if (el.roughness === 1.2 || el.roughness === 1.15) {
            el.roughness = 1.5;
            changed = true;
          }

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
      version: Number(meta.get("version") ?? "0") || 0,
      createdAt: Number(meta.get("createdAt") ?? String(now)) || now,
      updatedAt: Number(meta.get("updatedAt") ?? String(now)) || now,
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

  async exists(): Promise<boolean> {
    return this.readMetaMap().has("id");
  }

  async initBoard(
    id: string,
    title = "Untitled Board",
    initialElements: CanvasElement[] = [],
  ): Promise<BoardSnapshot> {
    const existing = this.readSnapshotSync();
    if (existing) return existing;

    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.writeMeta({
        id,
        title,
        background: "dots",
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
    boardIdHint?: string,
  ): Promise<BoardSnapshot> {
    let snapshot = this.readSnapshotSync();
    if (!snapshot) {
      if (!boardIdHint) {
        throw new Error("Board not initialized");
      }
      snapshot = await this.initBoard(boardIdHint, "Untitled Board");
    }

    const next = applyOps(
      {
        title: snapshot.title,
        background: snapshot.background,
        elements: snapshot.elements,
      },
      ops,
    );

    const nextVersion = snapshot.version + 1;
    const now = Date.now();

    this.ctx.storage.transactionSync(() => {
      this.writeMeta({
        title: next.title,
        background: next.background,
        version: String(nextVersion),
        updatedAt: String(now),
      });
      this.ctx.storage.sql.exec("DELETE FROM elements");
      for (const el of next.elements) {
        this.ctx.storage.sql.exec(
          "INSERT INTO elements (id, z_index, data) VALUES (?, ?, ?)",
          el.id,
          el.zIndex,
          JSON.stringify(el),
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

    await this.syncDirectory(updated);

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
    return updated;
  }

  async destroyBoard(): Promise<void> {
    const meta = this.readMetaMap();
    const id = meta.get("id");
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1000, "Board deleted");
      } catch {
        // Ignore
      }
    }
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM elements");
      this.ctx.storage.sql.exec("DELETE FROM meta");
    });
    if (id) {
      const dirId = this.env.BOARD_DIRECTORY.idFromName("global");
      await this.env.BOARD_DIRECTORY.get(dirId).deleteBoard(id);
    }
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

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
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
}
