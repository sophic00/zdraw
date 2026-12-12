import { BoardDO } from "./board-do";
import { BoardDirectoryDO } from "./directory-do";
import type { Env } from "./env";
import { handleWorkerRequest } from "./router";
import { createWorkerBoardStore } from "./store";

export { BoardDO, BoardDirectoryDO };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleWorkerRequest(request, env, createWorkerBoardStore(env));
  },
};
