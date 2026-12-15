import { DurableObject } from "cloudflare:workers";
import type { BoardSummary } from "../shared/schema";
import type { Env } from "./env";

type BoardRow = {
  id: string;
  title: string;
  share_token: string | null;
  element_count: number;
  created_at: number;
  updated_at: number;
};

function rowToSummary(row: BoardRow): BoardSummary {
  return {
    id: row.id,
    title: row.title,
    shareToken: row.share_token,
    elementCount: row.element_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class BoardDirectoryDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS boards (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        share_token TEXT UNIQUE,
        element_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_boards_updated ON boards(updated_at DESC);
      CREATE TABLE IF NOT EXISTS auth_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  async getSessionEpoch(): Promise<number> {
    const row = this.ctx.storage.sql
      .exec<{ value: string }>("SELECT value FROM auth_meta WHERE key = 'sessionEpoch'")
      .toArray()[0];
    return Number(row?.value) || 0;
  }

  async bumpSessionEpoch(): Promise<number> {
    const next = (await this.getSessionEpoch()) + 1;
    this.ctx.storage.sql.exec(
      "INSERT INTO auth_meta (key, value) VALUES ('sessionEpoch', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      String(next),
    );
    return next;
  }

  async listBoards(): Promise<BoardSummary[]> {
    const rows = this.ctx.storage.sql
      .exec<BoardRow>(
        "SELECT id, title, share_token, element_count, created_at, updated_at FROM boards ORDER BY updated_at DESC",
      )
      .toArray();
    return rows.map(rowToSummary);
  }

  async upsertBoardMeta(summary: BoardSummary): Promise<void> {
    this.ctx.storage.sql.exec(
      `INSERT INTO boards (id, title, share_token, element_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         share_token = excluded.share_token,
         element_count = excluded.element_count,
         updated_at = excluded.updated_at`,
      summary.id,
      summary.title,
      summary.shareToken,
      summary.elementCount,
      summary.createdAt,
      summary.updatedAt,
    );
  }

  async deleteBoard(id: string): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM boards WHERE id = ?", id);
  }

  async resolveShareToken(token: string): Promise<string | null> {
    const row = this.ctx.storage.sql
      .exec<{ id: string }>("SELECT id FROM boards WHERE share_token = ?", token)
      .toArray()[0];
    return row?.id ?? null;
  }
}
