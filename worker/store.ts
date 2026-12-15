import type { BoardOp } from "../shared/ops";
import {
  BoardSnapshotSchema,
  type BoardSnapshot,
  type BoardSummary,
  type CanvasElement,
} from "../shared/schema";
import type { Env } from "./env";

export interface BoardStore {
  listBoards(): Promise<BoardSummary[]>;
  createBoard(title?: string, initialElements?: CanvasElement[]): Promise<BoardSnapshot>;
  getBoard(boardId: string): Promise<BoardSnapshot | null>;
  applyOps(
    boardId: string,
    ops: BoardOp[],
    source: "user" | "agent",
    clientId?: string,
  ): Promise<BoardSnapshot | null>;
  deleteBoard(boardId: string): Promise<boolean>;
  setShareToken(boardId: string, enabled: boolean): Promise<BoardSnapshot | null>;
  getBoardByShareToken(shareToken: string): Promise<BoardSnapshot | null>;
  resolveShareToken(shareToken: string): Promise<string | null>;
  getSessionEpoch?(): Promise<number>;
  bumpSessionEpoch?(): Promise<number>;
}

function parseNullableSnapshot(raw: unknown): BoardSnapshot | null {
  return raw == null ? null : BoardSnapshotSchema.parse(raw);
}

function generateBoardId(): string {
  return `brd_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

function generateShareToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let token = "";
  for (const b of bytes) {
    token += b.toString(16).padStart(2, "0");
  }
  return token;
}

export function createWorkerBoardStore(env: Env): BoardStore {
  const getDirectory = () => {
    const id = env.BOARD_DIRECTORY.idFromName("global");
    return env.BOARD_DIRECTORY.get(id);
  };

  const getBoardStub = (boardId: string) => {
    const id = env.BOARD_DO.idFromName(boardId);
    return env.BOARD_DO.get(id);
  };

  return {
    async listBoards() {
      return getDirectory().listBoards();
    },

    async createBoard(title = "Untitled Board", initialElements = []) {
      const id = generateBoardId();
      const stub = getBoardStub(id);
      return BoardSnapshotSchema.parse(await stub.initBoard(id, title, initialElements));
    },

    async getBoard(boardId) {
      const stub = getBoardStub(boardId);
      return parseNullableSnapshot(await stub.getSnapshot());
    },

    async applyOps(boardId, ops, source, clientId) {
      const stub = getBoardStub(boardId);
      if (!(await stub.exists())) {
        return null;
      }
      return BoardSnapshotSchema.parse(await stub.applyMutation(ops, source, clientId, boardId));
    },

    async deleteBoard(boardId) {
      const stub = getBoardStub(boardId);
      if (!(await stub.exists())) {
        await getDirectory().deleteBoard(boardId);
        return false;
      }
      await stub.destroyBoard();
      return true;
    },

    async setShareToken(boardId, enabled) {
      const stub = getBoardStub(boardId);
      if (!(await stub.exists())) {
        return null;
      }
      const token = enabled ? generateShareToken() : null;
      return parseNullableSnapshot(await stub.setShareToken(token));
    },

    async resolveShareToken(shareToken) {
      return getDirectory().resolveShareToken(shareToken);
    },

    async getSessionEpoch() {
      return getDirectory().getSessionEpoch();
    },

    async bumpSessionEpoch() {
      return getDirectory().bumpSessionEpoch();
    },

    async getBoardByShareToken(shareToken) {
      const boardId = await getDirectory().resolveShareToken(shareToken);
      if (!boardId) return null;
      return parseNullableSnapshot(await getBoardStub(boardId).getSnapshot());
    },
  };
}
