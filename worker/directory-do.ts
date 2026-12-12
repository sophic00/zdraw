import { DurableObject } from "cloudflare:workers";
import type { BoardSummary } from "../shared/schema";
import type { Env } from "./env";

interface BoardRow {
  id: string;
  title: string;
  share_token: string | null;
  element_count: number;
  created_at: number;
  updated_at: number;
}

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
    `);
  }

  async listBoards(): Promise<BoardSummary[]> {
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT id, title, share_token, element_count, created_at, updated_at FROM boards ORDER BY updated_at DESC",
      )
      .toArray() as unknown as BoardRow[];
    return rows.map(rowToSummary);
  }

  async getBoardMeta(id: string): Promise<BoardSummary | null> {
    const row = this.ctx.storage.sql
      .exec(
        "SELECT id, title, share_token, element_count, created_at, updated_at FROM boards WHERE id = ?",
        id,
      )
      .toArray()[0] as unknown as BoardRow | undefined;
    return row ? rowToSummary(row) : null;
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

  async setShareToken(id: string, token: string | null): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE boards SET share_token = ?, updated_at = ? WHERE id = ?",
      token,
      Date.now(),
      id,
    );
  }

  async resolveShareToken(token: string): Promise<string | null> {
    const row = this.ctx.storage.sql
      .exec("SELECT id FROM boards WHERE share_token = ?", token)
      .toArray()[0] as unknown as { id: string } | undefined;
    return row?.id ?? null;
  }
}
