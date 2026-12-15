import type { BoardOp } from "../shared/ops";
import type { BackgroundStyle, BoardSnapshot, BoardSummary } from "../shared/schema";

export interface AuthStatus {
  configured: boolean;
  authenticated: boolean;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error ?? `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  getAuthStatus(): Promise<AuthStatus> {
    return requestJson<AuthStatus>("/api/auth/status");
  },

  login(token: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
  },

  logout(): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>("/api/auth/logout", {
      method: "POST",
    });
  },

  listBoards(): Promise<{ boards: BoardSummary[] }> {
    return requestJson<{ boards: BoardSummary[] }>("/api/boards");
  },

  createBoard(title?: string): Promise<{ board: BoardSnapshot }> {
    return requestJson<{ board: BoardSnapshot }>("/api/boards", {
      method: "POST",
      body: JSON.stringify({ title }),
    });
  },

  forkBoard(boardId: string, title?: string): Promise<{ board: BoardSnapshot }> {
    return requestJson<{ board: BoardSnapshot }>(
      `/api/boards/${encodeURIComponent(boardId)}/fork`,
      {
        method: "POST",
        body: JSON.stringify({ title }),
      },
    );
  },

  getBoard(boardId: string): Promise<{ board: BoardSnapshot }> {
    return requestJson<{ board: BoardSnapshot }>(`/api/boards/${encodeURIComponent(boardId)}`);
  },

  patchBoard(
    boardId: string,
    patch: { title?: string; background?: BackgroundStyle },
  ): Promise<{ board: BoardSnapshot }> {
    return requestJson<{ board: BoardSnapshot }>(`/api/boards/${encodeURIComponent(boardId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
  },

  deleteBoard(boardId: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(`/api/boards/${encodeURIComponent(boardId)}`, {
      method: "DELETE",
    });
  },

  applyOps(
    boardId: string,
    ops: BoardOp[],
    clientId: string,
  ): Promise<{ board: BoardSnapshot }> {
    return requestJson<{ board: BoardSnapshot }>(
      `/api/boards/${encodeURIComponent(boardId)}/ops`,
      {
        method: "POST",
        body: JSON.stringify({ ops, source: "user", clientId }),
      },
    );
  },

  setShareLink(boardId: string, enabled: boolean): Promise<{ board: BoardSnapshot; shareToken: string | null }> {
    return requestJson<{ board: BoardSnapshot; shareToken: string | null }>(
      `/api/boards/${encodeURIComponent(boardId)}/share`,
      {
        method: "POST",
        body: JSON.stringify({ enabled }),
      },
    );
  },

  importMermaid(
    boardId: string,
    payload: { code: string; mode: "shapes" | "block"; x?: number; y?: number; replace?: boolean },
  ): Promise<{ board: BoardSnapshot }> {
    return requestJson<{ board: BoardSnapshot }>(
      `/api/boards/${encodeURIComponent(boardId)}/mermaid`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },

  getSharedBoard(shareToken: string): Promise<{ board: BoardSnapshot; role: "viewer" }> {
    return requestJson<{ board: BoardSnapshot; role: "viewer" }>(
      `/api/share/${encodeURIComponent(shareToken)}`,
    );
  },
};

export type SocketEvent =
  | { type: "status"; status: "connecting" | "live" | "reconnecting" | "offline" }
  | { type: "snapshot"; board: BoardSnapshot }
  | {
      type: "ops";
      version: number;
      updatedAt: number;
      ops: BoardOp[];
      source: "user" | "agent";
      clientId?: string;
      title?: string;
      background?: BackgroundStyle;
    }
  | { type: "ack"; version: number }
  | { type: "closed"; code: number; reason: string }
  | { type: "error"; message: string };

export class BoardSocket {
  private ws: WebSocket | null = null;
  private closedByUser = false;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private attempt = 0;

  constructor(
    private readonly url: string,
    private readonly onEvent: (event: SocketEvent) => void,
  ) {}

  connect(): void {
    this.closedByUser = false;
    this.openSocket();
  }

  private openSocket(): void {
    if (this.closedByUser) return;
    this.onEvent({ type: "status", status: this.attempt === 0 ? "connecting" : "reconnecting" });

    const ws = new WebSocket(this.url);
    this.ws = ws;

    ws.addEventListener("open", () => {
      this.attempt = 0;
      this.onEvent({ type: "status", status: "live" });
      this.startPing();
    });

    ws.addEventListener("message", (evt) => {
      if (typeof evt.data !== "string") return;
      try {
        const msg = JSON.parse(evt.data) as SocketEvent;
        if (
          msg.type === "snapshot" ||
          msg.type === "ops" ||
          msg.type === "ack" ||
          msg.type === "error"
        ) {
          this.onEvent(msg);
        }
      } catch {
        // Ignore malformed message
      }
    });

    ws.addEventListener("close", (evt) => {
      this.stopPing();
      this.ws = null;
      if (this.closedByUser) {
        this.onEvent({ type: "status", status: "offline" });
        return;
      }
      if (evt.code === 1008 || (evt.code === 1000 && evt.reason === "Board deleted")) {
        this.closedByUser = true;
        this.onEvent({ type: "status", status: "offline" });
        this.onEvent({ type: "closed", code: evt.code, reason: evt.reason });
        return;
      }
      const delay = Math.min(8000, 500 * 2 ** Math.min(4, this.attempt++));
      this.onEvent({ type: "status", status: "reconnecting" });
      this.reconnectTimer = window.setTimeout(() => this.openSocket(), delay);
    });
  }

  sendOps(ops: BoardOp[]): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify({ type: "ops", ops }));
    return true;
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: "ping" }));
      }
    }, 25000);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  close(): void {
    this.closedByUser = true;
    this.stopPing();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close(1000, "Client closed");
      this.ws = null;
    }
  }
}
