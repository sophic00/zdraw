import type { BoardDO } from "./board-do";
import type { BoardDirectoryDO } from "./directory-do";

export interface Env {
  BOARD_DIRECTORY: DurableObjectNamespace<BoardDirectoryDO>;
  BOARD_DO: DurableObjectNamespace<BoardDO>;
  ZDRAW_TOKEN?: string;
  ASSETS?: Fetcher;
}
