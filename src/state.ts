import { getSceneBounds } from "../shared/geometry";
import { applyOps, type BoardOp } from "../shared/ops";
import {
  type BoardSnapshot,
  type BoardSummary,
  type CanvasElement,
  type FillStyle,
  type FontFamily,
} from "../shared/schema";
import { api, BoardSocket } from "./api";

export type ToolId =
  | "select"
  | "pan"
  | "rectangle"
  | "ellipse"
  | "diamond"
  | "arrow"
  | "freedraw"
  | "text"
  | "frame";

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export interface StyleDefaults {
  stroke: string;
  fill: string;
  fillStyle: FillStyle;
  strokeWidth: number;
  roughness: number;
  fontFamily: FontFamily;
}

export interface UndoEntry {
  forward: BoardOp[];
  inverse: BoardOp[];
}

export interface AppState {
  authChecked: boolean;
  authConfigured: boolean;
  authenticated: boolean;
  mode: "owner" | "share";
  shareToken: string | null;
  boards: BoardSummary[];
  board: BoardSnapshot | null;
  camera: Camera;
  tool: ToolId;
  defaults: StyleDefaults;
  selectedIds: Set<string>;
  undoStack: UndoEntry[];
  redoStack: UndoEntry[];
  theme: "light" | "dark";
  wsStatus: "connecting" | "live" | "reconnecting" | "offline";
  drawerOpen: boolean;
  modal: null | "mermaid" | "agent" | "share";
  editingMermaidId: string | null;
  toast: { text: string; accent?: boolean } | null;
  error: string | null;
}

function getInitialTheme(): "light" | "dark" {
  const saved = localStorage.getItem("zdraw_theme");
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function computeInverseOps(before: readonly CanvasElement[], ops: readonly BoardOp[]): BoardOp[] {
  const beforeMap = new Map(before.map((el) => [el.id, el]));
  const inverse: BoardOp[] = [];

  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i]!;
    if (op.op === "replace_all") {
      inverse.push({ op: "replace_all", elements: [...before] });
    } else if (op.op === "upsert") {
      const toRestore: CanvasElement[] = [];
      const toDelete: string[] = [];
      for (const el of op.elements) {
        const prev = beforeMap.get(el.id);
        if (prev) toRestore.push(prev);
        else toDelete.push(el.id);
      }
      if (toRestore.length > 0) inverse.push({ op: "upsert", elements: toRestore });
      if (toDelete.length > 0) inverse.push({ op: "delete", ids: toDelete });
    } else if (op.op === "patch") {
      const prev = beforeMap.get(op.id);
      if (prev) inverse.push({ op: "upsert", elements: [prev] });
    } else if (op.op === "delete") {
      const restored: CanvasElement[] = [];
      for (const id of op.ids) {
        const prev = beforeMap.get(id);
        if (prev) restored.push(prev);
      }
      if (restored.length > 0) inverse.push({ op: "upsert", elements: restored });
    }
  }
  return inverse;
}

export class Store {
  readonly clientId = crypto.randomUUID().slice(0, 8);
  private listeners = new Set<() => void>();
  private socket: BoardSocket | null = null;
  private toastTimer: number | null = null;

  state: AppState = {
    authChecked: false,
    authConfigured: true,
    authenticated: false,
    mode: "owner",
    shareToken: null,
    boards: [],
    board: null,
    camera: { x: 0, y: 0, zoom: 1 },
    tool: "select",
    defaults: {
      stroke: "#0F172A",
      fill: "transparent",
      fillStyle: "hachure",
      strokeWidth: 2,
      roughness: 1.5,
      fontFamily: "hand",
    },
    selectedIds: new Set(),
    undoStack: [],
    redoStack: [],
    theme: getInitialTheme(),
    wsStatus: "offline",
    drawerOpen: false,
    modal: null,
    editingMermaidId: null,
    toast: null,
    error: null,
  };

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    document.documentElement.dataset.theme = this.state.theme;
    for (const fn of this.listeners) fn();
  }

  setState(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  showToast(text: string, accent = false): void {
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.setState({ toast: { text, accent } });
    this.toastTimer = window.setTimeout(() => {
      this.setState({ toast: null });
    }, 2800);
  }

  toggleTheme(): void {
    const next = this.state.theme === "light" ? "dark" : "light";
    localStorage.setItem("zdraw_theme", next);
    this.setState({ theme: next });
  }

  async init(): Promise<void> {
    document.documentElement.dataset.theme = this.state.theme;
    const shareMatch = window.location.pathname.match(/^\/s\/([a-zA-Z0-9_-]+)$/);
    if (shareMatch) {
      await this.loadShareRoute(shareMatch[1]!);
      return;
    }

    try {
      const auth = await api.getAuthStatus();
      this.setState({
        authChecked: true,
        authConfigured: auth.configured,
        authenticated: auth.authenticated,
      });
      if (auth.authenticated) {
        await this.bootstrapOwner();
      }
    } catch (err) {
      this.setState({
        authChecked: true,
        error: err instanceof Error ? err.message : "Failed to initialize",
      });
    }
  }

  private async loadShareRoute(shareToken: string): Promise<void> {
    try {
      const { board } = await api.getSharedBoard(shareToken);
      this.setState({
        authChecked: true,
        authenticated: true,
        mode: "share",
        shareToken,
        board,
      });
      this.fitToContent();
      const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
      this.connectSocket(
        `${wsProto}//${window.location.host}/ws/share/${encodeURIComponent(shareToken)}?clientId=${this.clientId}`,
      );
    } catch (err) {
      this.setState({
        authChecked: true,
        mode: "share",
        shareToken,
        error: err instanceof Error ? err.message : "Share link not found",
      });
    }
  }

  async login(token: string): Promise<void> {
    await api.login(token);
    this.setState({ authenticated: true, error: null });
    await this.bootstrapOwner();
  }

  async logout(): Promise<void> {
    this.socket?.close();
    this.socket = null;
    await api.logout();
    this.setState({
      authenticated: false,
      board: null,
      boards: [],
      selectedIds: new Set(),
      wsStatus: "offline",
    });
  }

  async bootstrapOwner(): Promise<void> {
    const { boards } = await api.listBoards();
    const urlBoard = new URLSearchParams(window.location.search).get("board");
    let targetId = urlBoard && boards.some((b) => b.id === urlBoard) ? urlBoard : boards[0]?.id;

    if (!targetId) {
      const { board } = await api.createBoard("Untitled Board");
      this.setState({ boards: [toSummary(board)] });
      await this.openBoard(board.id, board);
      return;
    }

    this.setState({ boards });
    await this.openBoard(targetId);
  }

  async refreshBoards(): Promise<void> {
    const { boards } = await api.listBoards();
    this.setState({ boards });
  }

  async createBoard(title = "Untitled Board"): Promise<void> {
    const { board } = await api.createBoard(title);
    await this.refreshBoards();
    await this.openBoard(board.id, board);
    this.setState({ drawerOpen: false });
  }

  async deleteBoard(boardId: string): Promise<void> {
    await api.deleteBoard(boardId);
    const { boards } = await api.listBoards();
    this.setState({ boards });
    if (this.state.board?.id === boardId) {
      if (boards[0]) {
        await this.openBoard(boards[0].id);
      } else {
        await this.createBoard("Untitled Board");
      }
    }
  }

  async openBoard(boardId: string, preloaded?: BoardSnapshot): Promise<void> {
    const board = preloaded ?? (await api.getBoard(boardId)).board;
    const url = new URL(window.location.href);
    url.searchParams.set("board", board.id);
    window.history.replaceState(null, "", url.toString());

    this.setState({
      board,
      selectedIds: new Set(),
      undoStack: [],
      redoStack: [],
    });
    this.fitToContent();

    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    this.connectSocket(
      `${wsProto}//${window.location.host}/ws/boards/${encodeURIComponent(board.id)}?clientId=${this.clientId}`,
    );
  }

  private connectSocket(url: string): void {
    this.socket?.close();
    const sock = new BoardSocket(url, (evt) => {
      if (evt.type === "status") {
        this.setState({ wsStatus: evt.status });
        return;
      }
      if (evt.type === "error") {
        this.showToast(evt.message);
        return;
      }
      if (evt.type === "snapshot") {
        const wasEmpty = !this.state.board || this.state.board.elements.length === 0;
        this.setState({ board: evt.board });
        if (wasEmpty && evt.board.elements.length > 0) {
          this.fitToContent();
        }
        return;
      }
      if (evt.type === "ops") {
        if (!this.state.board) return;
        const wasEmpty = this.state.board.elements.length === 0;
        const nextSlice = applyOps(
          {
            title: evt.title ?? this.state.board.title,
            background: evt.background ?? this.state.board.background,
            elements: this.state.board.elements,
          },
          evt.ops,
        );
        const updated: BoardSnapshot = {
          ...this.state.board,
          title: nextSlice.title,
          background: nextSlice.background,
          elements: nextSlice.elements,
          version: evt.version,
          updatedAt: evt.updatedAt,
        };
        this.setState({ board: updated });
        if (evt.source === "agent") {
          this.showToast("Agent updated the board", true);
          if (wasEmpty && updated.elements.length > 0) {
            this.fitToContent();
          }
        }
      }
    });
    this.socket = sock;
    sock.connect();
  }

  commitOps(ops: BoardOp[], recordUndo = true): void {
    if (this.state.mode !== "owner" || !this.state.board || ops.length === 0) return;

    const beforeElements = this.state.board.elements;
    const nextSlice = applyOps(
      {
        title: this.state.board.title,
        background: this.state.board.background,
        elements: beforeElements,
      },
      ops,
    );

    const undoStack = recordUndo
      ? [...this.state.undoStack.slice(-79), { forward: ops, inverse: computeInverseOps(beforeElements, ops) }]
      : this.state.undoStack;

    this.setState({
      board: {
        ...this.state.board,
        title: nextSlice.title,
        background: nextSlice.background,
        elements: nextSlice.elements,
        version: this.state.board.version + 1,
        updatedAt: Date.now(),
      },
      undoStack,
      redoStack: recordUndo ? [] : this.state.redoStack,
    });

    const sent = this.socket?.sendOps(ops) ?? false;
    if (!sent) {
      void api.applyOps(this.state.board.id, ops, this.clientId).catch((err) => {
        this.showToast(err instanceof Error ? err.message : "Sync failed");
      });
    }
  }

  undo(): void {
    if (this.state.mode !== "owner" || this.state.undoStack.length === 0) return;
    const entry = this.state.undoStack[this.state.undoStack.length - 1]!;
    this.setState({
      undoStack: this.state.undoStack.slice(0, -1),
      redoStack: [...this.state.redoStack, entry],
      selectedIds: new Set(),
    });
    this.commitOps(entry.inverse, false);
  }

  redo(): void {
    if (this.state.mode !== "owner" || this.state.redoStack.length === 0) return;
    const entry = this.state.redoStack[this.state.redoStack.length - 1]!;
    this.setState({
      redoStack: this.state.redoStack.slice(0, -1),
      undoStack: [...this.state.undoStack, entry],
      selectedIds: new Set(),
    });
    this.commitOps(entry.forward, false);
  }

  fitToContent(viewportW = window.innerWidth, viewportH = window.innerHeight): void {
    const board = this.state.board;
    if (!board || board.elements.length === 0) {
      this.setState({ camera: { x: 0, y: 0, zoom: 1 } });
      return;
    }
    const bounds = getSceneBounds(board.elements);
    if (!bounds) return;
    const pad = 90;
    const availW = Math.max(200, viewportW - pad * 2);
    const availH = Math.max(200, viewportH - pad * 2);
    const zoom = Math.max(0.2, Math.min(1.5, Math.min(availW / bounds.width, availH / bounds.height)));
    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height / 2;
    this.setState({
      camera: {
        x: viewportW / 2 - cx * zoom,
        y: viewportH / 2 - cy * zoom,
        zoom,
      },
    });
  }

  zoomAt(factor: number, screenX = window.innerWidth / 2, screenY = window.innerHeight / 2): void {
    const cam = this.state.camera;
    const nextZoom = Math.max(0.15, Math.min(4, cam.zoom * factor));
    const worldX = (screenX - cam.x) / cam.zoom;
    const worldY = (screenY - cam.y) / cam.zoom;
    this.setState({
      camera: {
        zoom: nextZoom,
        x: screenX - worldX * nextZoom,
        y: screenY - worldY * nextZoom,
      },
    });
  }
}

function toSummary(b: BoardSnapshot): BoardSummary {
  return {
    id: b.id,
    title: b.title,
    shareToken: b.shareToken,
    elementCount: b.elements.length,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  };
}
