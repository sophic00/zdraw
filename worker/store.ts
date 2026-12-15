import type { BoardOp } from "../shared/ops";
import {
  type BackgroundStyle,
  BoardSnapshotSchema,
  type BoardSnapshot,
  type BoardSummary,
  type CanvasElement,
  defaultForkTitle,
} from "../shared/schema";
import type { Env } from "./env";

export interface BoardStore {
  listBoards(): Promise<BoardSummary[]>;
  createBoard(
    title?: string,
    initialElements?: CanvasElement[],
    background?: BackgroundStyle,
  ): Promise<BoardSnapshot>;
  forkBoard(boardId: string, title?: string): Promise<BoardSnapshot | null>;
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

    async createBoard(title = "Untitled Board", initialElements = [], background = "dots") {
      const id = generateBoardId();
      const stub = getBoardStub(id);
      return BoardSnapshotSchema.parse(await stub.initBoard(id, title, initialElements, background));
    },

    async forkBoard(boardId, title) {
      const source = await this.getBoard(boardId);
      if (!source) return null;
      const nextTitle = title?.trim().slice(0, 160) || defaultForkTitle(source.title);
      return this.createBoard(nextTitle, source.elements, source.background);
    },

    async getBoard(boardId) {
      const stub = getBoardStub(boardId);
      return parseNullableSnapshot(await stub.getSnapshot());
    },

    async applyOps(boardId, ops, source, clientId) {
      const stub = getBoardStub(boardId);
      return parseNullableSnapshot(await stub.applyMutation(ops, source, clientId));
    },

    async deleteBoard(boardId) {
      const stub = getBoardStub(boardId);
      return stub.destroyBoard(boardId);
    },

    async setShareToken(boardId, enabled) {
      const stub = getBoardStub(boardId);
      const token = enabled ? generateShareToken() : null;
      return parseNullableSnapshot(await stub.setShareToken(token));
    },

    async getSessionEpoch() {
      return getDirectory().getSessionEpoch();
    },

    async bumpSessionEpoch() {
      return getDirectory().bumpSessionEpoch();
    },

    async resolveShareToken(shareToken) {
      return getDirectory().resolveShareToken(shareToken);
    },

    async getBoardByShareToken(shareToken) {
      const boardId = await getDirectory().resolveShareToken(shareToken);
      if (!boardId) return null;
      return parseNullableSnapshot(await getBoardStub(boardId).getSnapshot());
    },
  };
}
