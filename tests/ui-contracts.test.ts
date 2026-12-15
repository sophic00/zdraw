// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createElement,
  estimateTextDimensions,
  type BoardSnapshot,
  type BoardSummary,
} from "../shared/schema";
import { api } from "../src/api";
import { sketchifyMermaidSvg } from "../src/canvas/rough-svg";
import { Store } from "../src/state";
import { mountApp } from "../src/ui/app-shell";
import { resetBoardPickerSession } from "../src/ui/board-picker";
import { renderModal } from "../src/ui/modals";

function makeBoard(overrides: Partial<BoardSnapshot> = {}): BoardSnapshot {
  return {
    id: "brd_1",
    title: "Architecture",
    background: "dots",
    shareToken: null,
    elements: [],
    version: 1,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makeSummary(b: BoardSnapshot): BoardSummary {
  return {
    id: b.id,
    title: b.title,
    shareToken: b.shareToken,
    elementCount: b.elements.length,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  };
}

function createOwnerStore(boards: BoardSnapshot[]): Store {
  const store = new Store();
  const current = boards[0] ?? makeBoard();
  store.setState({
    authChecked: true,
    authConfigured: true,
    authenticated: true,
    mode: "owner",
    boards: boards.map(makeSummary),
    board: current,
  });
  return store;
}

describe("UI contracts (happy-dom)", () => {
  beforeEach(() => {
    resetBoardPickerSession();
    document.body.innerHTML = "";
    vi.spyOn(api, "applyOps").mockResolvedValue({
      board: makeBoard({ version: 2, updatedAt: 3000 }),
    });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetBoardPickerSession();
    document.body.innerHTML = "";
  });

  it("enables 'Convert to editable shapes' in Edit Mermaid Block for sequence and flowchart diagrams and supports undo", () => {
    for (const code of [
      "sequenceDiagram\n  Agent->>Worker: POST /mcp\n  Worker-->>Browser: Push",
      "flowchart LR\n  A[Client] --> B[Worker]",
    ]) {
      const mermaidEl = createElement({
        id: "m_1",
        type: "mermaid",
        x: 120,
        y: 80,
        width: 400,
        height: 200,
        code,
      });
      const store = createOwnerStore([makeBoard({ elements: [mermaidEl] })]);
      store.setState({ modal: "mermaid", editingMermaidId: mermaidEl.id });

      const modalEl = renderModal(store);
      expect(modalEl).not.toBeNull();
      const buttons = Array.from(modalEl!.querySelectorAll("button"));
      const convertBtn = buttons.find((b) => b.textContent === "Convert to editable shapes") as
        | HTMLButtonElement
        | undefined;
      expect(convertBtn).toBeDefined();
      expect(convertBtn!.disabled).toBe(false);

      convertBtn!.click();

      expect(store.state.modal).toBeNull();
      expect(store.state.editingMermaidId).toBeNull();
      expect(store.state.toast?.text).toBe("Converted to editable shapes");
      const elementsAfter = store.state.board!.elements;
      expect(elementsAfter.some((el) => el.id === mermaidEl.id)).toBe(false);
      expect(elementsAfter.length).toBeGreaterThan(1);
      expect(store.state.selectedIds.size).toBe(elementsAfter.length);

      store.undo();
      expect(store.state.board!.elements).toHaveLength(1);
      expect(store.state.board!.elements[0]!.id).toBe(mermaidEl.id);
    }
  });

  it("toggles 'Convert to editable shapes' dynamically on edit and disables it for ER diagrams", () => {
    const erEl = createElement({
      id: "m_er",
      type: "mermaid",
      x: 50,
      y: 50,
      width: 300,
      height: 200,
      code: "erDiagram\n  USER ||--o{ BOARD : owns",
    });
    const store = createOwnerStore([makeBoard({ elements: [erEl] })]);
    store.setState({ modal: "mermaid", editingMermaidId: erEl.id });

    const modalEl = renderModal(store)!;
    const textarea = modalEl.querySelector("textarea") as HTMLTextAreaElement;
    const buttons = Array.from(modalEl.querySelectorAll("button"));
    const convertBtn = buttons.find((b) => b.textContent === "Convert to editable shapes")!;
    const saveBtn = buttons.find((b) => b.textContent === "Save Mermaid block")!;

    expect(convertBtn.disabled).toBe(true);
    expect(saveBtn.disabled).toBe(false);

    // Edit diagram to a flowchart -> Convert should become enabled and convert edited code
    textarea.value = "flowchart LR\n  Alpha[Alpha Node] --> Beta[Beta Node]";
    textarea.dispatchEvent(new Event("input"));
    expect(convertBtn.disabled).toBe(false);

    convertBtn.click();
    const labels = store.state.board!.elements.map((e) => e.label).filter(Boolean);
    expect(labels).toContain("Alpha Node");
    expect(labels).toContain("Beta Node");
    expect(store.state.board!.elements.some((e) => e.id === erEl.id)).toBe(false);
  });

  it("pre-selects the second board in Ctrl+K picker, filters, creates from query, and preserves query across re-renders", async () => {
    const b1 = makeBoard({ id: "brd_1", title: "Alpha Board", updatedAt: 3000 });
    const b2 = makeBoard({ id: "brd_2", title: "Beta Board", updatedAt: 2000 });
    const b3 = makeBoard({ id: "brd_3", title: "Gamma Notes", updatedAt: 1000 });
    const store = createOwnerStore([b1, b2, b3]);

    const getBoardSpy = vi.spyOn(api, "getBoard").mockResolvedValue({ board: b2 });
    const createBoardSpy = vi.spyOn(api, "createBoard").mockImplementation(async (title) => ({
      board: makeBoard({ id: "brd_new", title, updatedAt: 4000 }),
    }));
    const listBoardsSpy = vi.spyOn(api, "listBoards").mockResolvedValue({
      boards: [b1, b2, b3].map(makeSummary),
    });

    // refreshBoards should not notify subscribers when boards are unchanged
    let emissions = 0;
    const unsub = store.subscribe(() => {
      emissions++;
    });
    await store.refreshBoards();
    expect(listBoardsSpy).toHaveBeenCalledTimes(1);
    expect(emissions).toBe(0);
    unsub();

    // Opening picker with multiple boards pre-selects index 1 (b2)
    store.setState({ modal: "boards" });
    let picker = renderModal(store)!;
    let options = Array.from(picker.querySelectorAll<HTMLElement>("[role='option']"));
    expect(options[1]!.getAttribute("aria-selected")).toBe("true");

    // Typing preserves query across re-renders of renderModal while modal stays open
    const input = picker.querySelector(".picker-input") as HTMLInputElement;
    input.value = "gam";
    input.dispatchEvent(new Event("input"));

    picker = renderModal(store)!;
    const rerenderedInput = picker.querySelector(".picker-input") as HTMLInputElement;
    expect(rerenderedInput.value).toBe("gam");
    options = Array.from(picker.querySelectorAll<HTMLElement>("[role='option']"));
    expect(options.map((o) => o.textContent)).toEqual([
      expect.stringContaining("Gamma Notes"),
      expect.stringContaining('Create "gam"'),
    ]);

    // Typing a non-matching query highlights Create "<name>" and Enter creates the board
    rerenderedInput.value = "Roadmap 2027";
    rerenderedInput.dispatchEvent(new Event("input"));
    rerenderedInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Promise.resolve();
    expect(createBoardSpy).toHaveBeenCalledWith("Roadmap 2027");

    // Reopening after closing resets query and lets Enter switch to pre-selected b2
    store.setState({ modal: null });
    renderModal(store); // triggers session reset
    store.setState({ modal: "boards", board: b1, boards: [b1, b2, b3].map(makeSummary) });
    const reopened = renderModal(store)!;
    const reopenedInput = reopened.querySelector(".picker-input") as HTMLInputElement;
    expect(reopenedInput.value).toBe("");
    reopenedInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Promise.resolve();
    expect(getBoardSpy).toHaveBeenCalledWith("brd_2");
    expect(store.state.modal).toBeNull();
  });

  it("omits the Boards button from top-bar and handles Ctrl+K / Ctrl+Shift+K / Escape shortcuts even from title input", () => {
    vi.spyOn(api, "listBoards").mockResolvedValue({ boards: [] });
    // Suppress real canvas rendering in happy-dom
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    const store = createOwnerStore([makeBoard({ id: "brd_1", title: "My Board" })]);
    const root = document.createElement("div");
    document.body.appendChild(root);
    mountApp(root, store);

    const topBarButtons = Array.from(root.querySelectorAll(".top-bar button")).map((b) =>
      b.textContent?.trim(),
    );
    expect(topBarButtons).not.toContain("Boards");

    const titleInput = root.querySelector(".title-input") as HTMLInputElement;
    expect(titleInput).not.toBeNull();
    titleInput.focus();
    expect(document.activeElement).toBe(titleInput);

    // Ctrl+Shift+K should NOT open the board picker
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, shiftKey: true, bubbles: true }),
    );
    expect(store.state.modal).toBeNull();

    // Ctrl+K opens the picker even while titleInput is focused
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    expect(store.state.modal).toBe("boards");
    expect(root.querySelector(".picker-modal")).not.toBeNull();

    // Ctrl+K again toggles it closed
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    expect(store.state.modal).toBeNull();

    // Re-open with Ctrl+K and close with Escape
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    expect(store.state.modal).toBe("boards");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(store.state.modal).toBeNull();

    // Clean up controller event listeners
    store.setState({ authenticated: false });
  });

  it("preserves open Mermaid modal draft textarea across unrelated HUD/store updates", () => {
    vi.spyOn(api, "listBoards").mockResolvedValue({ boards: [] });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    const store = createOwnerStore([makeBoard({ id: "brd_1", title: "My Board" })]);
    const root = document.createElement("div");
    document.body.appendChild(root);
    mountApp(root, store);

    store.setState({ modal: "mermaid", editingMermaidId: null });
    const textarea = root.querySelector(".modal textarea") as HTMLTextAreaElement | null;
    expect(textarea).not.toBeNull();

    const draft = "flowchart LR\n  DraftNode[My Unsaved Draft] --> Next[Target]";
    textarea!.value = draft;
    textarea!.dispatchEvent(new Event("input"));

    // Simulate live sync status / agent toast while modal is open
    store.setState({ wsStatus: "reconnecting" });
    store.showToast("Agent updated the board", true);

    const currentTextarea = root.querySelector(".modal textarea") as HTMLTextAreaElement | null;
    expect(currentTextarea).toBe(textarea);
    expect(currentTextarea?.value).toBe(draft);

    store.setState({ authenticated: false });
  });

  it("preloads Excalifont on mount and converts pasted Mermaid diagrams while ignoring non-Mermaid or focused inputs", () => {
    vi.spyOn(api, "listBoards").mockResolvedValue({ boards: [] });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    const fontLoad = vi.fn().mockResolvedValue([]);
    const origFontsDesc = Object.getOwnPropertyDescriptor(document, "fonts");
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: {
        load: fontLoad,
        ready: Promise.resolve(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    try {
      const store = createOwnerStore([makeBoard({ id: "brd_1", title: "Paste Test" })]);
      const root = document.createElement("div");
      document.body.appendChild(root);
      mountApp(root, store);

      expect(fontLoad).toHaveBeenCalledWith('16px "Excalifont"');

      const dispatchPaste = (text: string) => {
        const evt = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(evt, "clipboardData", {
          value: { getData: () => text },
        });
        window.dispatchEvent(evt);
        return evt;
      };

      // Plain text should not trigger Mermaid paste
      const plainEvt = dispatchPaste("just regular clipboard text");
      expect(plainEvt.defaultPrevented).toBe(false);
      expect(store.state.board!.elements).toHaveLength(0);

      // Focused title input should suppress Mermaid paste interception
      const titleInput = root.querySelector(".title-input") as HTMLInputElement;
      titleInput.focus();
      const focusedEvt = dispatchPaste("flowchart LR\n  A --> B");
      expect(focusedEvt.defaultPrevented).toBe(false);
      expect(store.state.board!.elements).toHaveLength(0);
      titleInput.blur();

      // Fenced Mermaid flowchart paste converts to editable shapes
      const flowEvt = dispatchPaste("```mermaid\nflowchart LR\n  Client --> Worker\n```");
      expect(flowEvt.defaultPrevented).toBe(true);
      expect(store.state.toast?.text).toBe("Pasted Mermaid flowchart");
      expect(store.state.board!.elements.some((e) => e.label === "Client")).toBe(true);

      // Sequence diagram paste converts to editable shapes
      const seqEvt = dispatchPaste("sequenceDiagram\n  User->>API: Request");
      expect(seqEvt.defaultPrevented).toBe(true);
      expect(store.state.toast?.text).toBe("Pasted Mermaid sequence diagram");
      expect(store.state.board!.elements.some((e) => e.id.startsWith("seq_User_top"))).toBe(true);

      store.setState({ authenticated: false });
    } finally {
      if (origFontsDesc) {
        Object.defineProperty(document, "fonts", origFontsDesc);
      } else {
        delete (document as unknown as { fonts?: unknown }).fonts;
      }
    }
  });

  it("prevents default on text-tool canvas pointerdown so the inline editor keeps focus", () => {
    vi.spyOn(api, "listBoards").mockResolvedValue({ boards: [] });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    const store = createOwnerStore([makeBoard({ id: "brd_1", title: "Text Tool Test" })]);
    const root = document.createElement("div");
    document.body.appendChild(root);
    mountApp(root, store);

    const canvas = root.querySelector("canvas") as HTMLCanvasElement;
    expect(canvas).not.toBeNull();
    canvas.setPointerCapture = vi.fn();

    store.setState({ tool: "text" });
    const evt = new PointerEvent("pointerdown", {
      button: 0,
      clientX: 200,
      clientY: 200,
      bubbles: true,
      cancelable: true,
    });
    canvas.dispatchEvent(evt);

    const editor = document.querySelector(".inline-editor") as HTMLTextAreaElement | null;
    expect(evt.defaultPrevented).toBe(true);
    expect(editor).not.toBeNull();
    expect(document.activeElement).toBe(editor);

    store.setState({ authenticated: false });
  });

  it("updates text fontSize, refits box dimensions, and updates text align from the inspector", () => {
    vi.spyOn(api, "listBoards").mockResolvedValue({ boards: [] });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    const textEl = createElement({
      id: "txt_1",
      type: "text",
      text: "Hello",
      x: 0,
      y: 0,
      width: 300,
      height: 200,
    });
    const store = createOwnerStore([
      makeBoard({ id: "brd_1", title: "Inspector Text", elements: [textEl] }),
    ]);
    const root = document.createElement("div");
    document.body.appendChild(root);
    mountApp(root, store);

    store.setState({ selectedIds: new Set(["txt_1"]) });
    expect(root.querySelector('[aria-label="Fill None"]')).toBeNull();

    const sizeBtn = root.querySelector('[aria-label="Font size 28"]') as HTMLButtonElement | null;
    expect(sizeBtn).not.toBeNull();
    sizeBtn!.click();

    const resized = store.state.board!.elements.find((e) => e.id === "txt_1")!;
    expect(resized.fontSize).toBe(28);
    const expectedDims = estimateTextDimensions("Hello", 28, resized.fontFamily);
    expect(resized.width).toBe(expectedDims.width);
    expect(resized.height).toBe(expectedDims.height);

    const alignBtn = root.querySelector('[aria-label="Align center"]') as HTMLButtonElement | null;
    expect(alignBtn).not.toBeNull();
    alignBtn!.click();

    const aligned = store.state.board!.elements.find((e) => e.id === "txt_1")!;
    expect(aligned.type === "text" && aligned.align).toBe("center");

    store.setState({ authenticated: false });
  });

  it("undoes and redoes move, text resize, arrow-handle, and create-shape drags", () => {
    vi.spyOn(api, "listBoards").mockResolvedValue({ boards: [] });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    const rectEl = createElement({
      id: "rect_1",
      type: "rectangle",
      x: 100,
      y: 100,
      width: 100,
      height: 60,
    });
    const textEl = createElement({
      id: "txt_1",
      type: "text",
      text: "Hello",
      x: 100,
      y: 260,
      fontSize: 15,
    });
    const arrowEl = createElement({
      id: "arr_1",
      type: "arrow",
      x: 100,
      y: 400,
      points: [
        [0, 0],
        [80, 0],
      ],
    });

    const store = createOwnerStore([
      makeBoard({ id: "brd_1", title: "Drag Undo", elements: [rectEl, textEl, arrowEl] }),
    ]);
    const root = document.createElement("div");
    document.body.appendChild(root);
    mountApp(root, store);

    const canvas = root.querySelector("canvas") as HTMLCanvasElement;
    canvas.setPointerCapture = vi.fn();
    canvas.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 800,
      height: 600,
      right: 800,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const drag = (x1: number, y1: number, x2: number, y2: number) => {
      canvas.dispatchEvent(
        new PointerEvent("pointerdown", { button: 0, clientX: x1, clientY: y1, bubbles: true }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", { clientX: x2, clientY: y2, bubbles: true }),
      );
      window.dispatchEvent(
        new PointerEvent("pointerup", { button: 0, clientX: x2, clientY: y2, bubbles: true }),
      );
    };

    const getEl = (id: string) => store.state.board!.elements.find((e) => e.id === id);

    // 1. Move drag (rect_1 is on top or select it explicitly before moving)
    store.setState({ selectedIds: new Set(["rect_1"]), tool: "select" });
    drag(150, 130, 250, 230);
    expect(getEl("rect_1")?.x).toBe(200);
    expect(getEl("rect_1")?.y).toBe(200);
    store.undo();
    expect(getEl("rect_1")?.x).toBe(100);
    expect(getEl("rect_1")?.y).toBe(100);
    store.redo();
    expect(getEl("rect_1")?.x).toBe(200);
    expect(getEl("rect_1")?.y).toBe(200);

    // 2. Text resize drag
    store.setState({ selectedIds: new Set(["txt_1"]), tool: "select" });
    const origW = textEl.width;
    const origH = textEl.height;
    drag(100 + origW, 260 + origH, 100 + origW + 120, 260 + origH + 60);
    const scaledSize = getEl("txt_1")!.fontSize;
    expect(scaledSize).toBeGreaterThan(15);
    store.undo();
    expect(getEl("txt_1")?.fontSize).toBe(15);
    expect(getEl("txt_1")?.width).toBe(origW);
    expect(getEl("txt_1")?.height).toBe(origH);
    store.redo();
    expect(getEl("txt_1")?.fontSize).toBe(scaledSize);

    // 3. Arrow handle drag
    store.setState({ selectedIds: new Set(["arr_1"]), tool: "select" });
    drag(180, 400, 240, 460);
    const movedArrow = getEl("arr_1");
    expect(movedArrow?.type === "arrow" && movedArrow.points[1]).toEqual([140, 60]);
    store.undo();
    const restoredArrow = getEl("arr_1");
    expect(restoredArrow?.type === "arrow" && restoredArrow.points[1]).toEqual([80, 0]);
    store.redo();
    const redoneArrow = getEl("arr_1");
    expect(redoneArrow?.type === "arrow" && redoneArrow.points[1]).toEqual([140, 60]);

    // 4. Create-shape drag
    store.setState({ tool: "rectangle" });
    const countBefore = store.state.board!.elements.length;
    drag(300, 300, 420, 380);
    expect(store.state.board!.elements.length).toBe(countBefore + 1);
    store.undo();
    expect(store.state.board!.elements.length).toBe(countBefore);
    store.redo();
    expect(store.state.board!.elements.length).toBe(countBefore + 1);

    store.setState({ authenticated: false });
  });

  it("sanitizes dangerous tags, event handlers, and javascript URLs in Mermaid SVG output", () => {
    const dirty =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="alert(1)">' +
      '<script>alert(2)</script>' +
      '<foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(3)"/></body></foreignObject>' +
      '<a href="javascript:alert(4)"><rect x="10" y="10" width="40" height="20" fill="#fff" stroke="#000" onclick="alert(5)"/></a>' +
      "</svg>";
    const clean = sketchifyMermaidSvg(dirty, 7);
    expect(clean).toContain("<svg");
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/<foreignobject/i);
    expect(clean).not.toMatch(/on(?:load|error|click)=/i);
    expect(clean).not.toMatch(/javascript:/i);
  });

  it("batches drag ops until pointerup, scales freedraw points on resize, preserves HUD DOM nodes across pan/zoom, and avoids duplicate title PATCH", () => {
    vi.spyOn(api, "listBoards").mockResolvedValue({ boards: [] });
    const patchBoardSpy = vi.spyOn(api, "patchBoard").mockResolvedValue({ board: makeBoard() });
    const applyOpsSpy = vi.spyOn(api, "applyOps").mockResolvedValue({
      board: makeBoard({ version: 2, updatedAt: 3000 }),
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    const rectEl = createElement({
      id: "rect_1",
      type: "rectangle",
      x: 100,
      y: 100,
      width: 100,
      height: 60,
    });
    const freeEl = createElement({
      id: "free_1",
      type: "freedraw",
      x: 300,
      y: 100,
      width: 100,
      height: 50,
      points: [
        [0, 0],
        [100, 50],
      ],
    });
    const store = createOwnerStore([
      makeBoard({ id: "brd_1", title: "Perf Board", elements: [rectEl, freeEl] }),
    ]);
    const root = document.createElement("div");
    document.body.appendChild(root);
    mountApp(root, store);

    const titleInput = root.querySelector(".title-input") as HTMLInputElement;
    const toolRail = root.querySelector(".tool-rail") as HTMLElement;
    expect(titleInput).not.toBeNull();
    expect(toolRail).not.toBeNull();

    // Panning/zooming must NOT tear down titleInput or toolRail DOM nodes
    store.setState({ camera: { x: 40, y: 25, zoom: 1.5 } });
    expect(root.querySelector(".title-input")).toBe(titleInput);
    expect(root.querySelector(".tool-rail")).toBe(toolRail);
    expect(root.querySelector(".zoom-label")?.textContent).toBe("150%");

    store.setState({ wsStatus: "reconnecting" });
    expect(root.querySelector(".sync-pill.sync-reconnecting")?.textContent).toContain("Reconnecting");

    // Title rename commits via set_meta without calling api.patchBoard
    titleInput.value = "Renamed Board";
    titleInput.dispatchEvent(new Event("change"));
    expect(store.state.board!.title).toBe("Renamed Board");
    expect(patchBoardSpy).not.toHaveBeenCalled();

    const canvas = root.querySelector("canvas") as HTMLCanvasElement;
    canvas.setPointerCapture = vi.fn();
    canvas.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 800,
      height: 600,
      right: 800,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    store.setState({ camera: { x: 0, y: 0, zoom: 1 }, selectedIds: new Set(["rect_1"]), tool: "select" });
    applyOpsSpy.mockClear();

    // Multiple pointermove frames should NOT call api.applyOps until pointerup
    canvas.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 150, clientY: 130, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 170, clientY: 140, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 190, clientY: 150, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 210, clientY: 160, bubbles: true }));
    expect(applyOpsSpy).toHaveBeenCalledTimes(0);

    window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 210, clientY: 160, bubbles: true }));
    expect(applyOpsSpy).toHaveBeenCalledTimes(1);

    // Resizing freedraw scales its points proportionally
    store.setState({ selectedIds: new Set(["free_1"]), tool: "select" });
    applyOpsSpy.mockClear();
    // SE handle is at (300+100, 100+50) = (400, 150); drag to (500, 200) -> 2x width & height
    canvas.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 400, clientY: 150, bubbles: true }));
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 500, clientY: 200, bubbles: true }));
    expect(applyOpsSpy).toHaveBeenCalledTimes(0);
    window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 500, clientY: 200, bubbles: true }));
    expect(applyOpsSpy).toHaveBeenCalledTimes(1);

    const resizedFree = store.state.board!.elements.find((e) => e.id === "free_1");
    expect(resizedFree?.type).toBe("freedraw");
    if (resizedFree?.type === "freedraw") {
      expect(resizedFree.width).toBe(200);
      expect(resizedFree.height).toBe(100);
      expect(resizedFree.points[1]).toEqual([200, 100]);
    }

    store.setState({ authenticated: false });
  });

  it("replays queued offline/pending ops on WebSocket reconnect snapshot", async () => {
    const sentPayloads: string[] = [];

    class MockWebSocket {
      static OPEN = 1;
      readyState = 1;
      private listeners = new Map<string, EventListener[]>();
      constructor(_url: string) {
        sockets.push(this);
      }
      addEventListener(type: string, cb: EventListener) {
        const list = this.listeners.get(type) ?? [];
        list.push(cb);
        this.listeners.set(type, list);
      }
      dispatchEvent(evt: Event): boolean {
        for (const cb of this.listeners.get(evt.type) ?? []) cb(evt);
        return true;
      }
      send(data: string) {
        sentPayloads.push(data);
      }
      close() {}
    }

    const sockets: MockWebSocket[] = [];

    const origWs = globalThis.WebSocket;
    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket =
      MockWebSocket as unknown as typeof WebSocket;

    try {
      const baseBoard = makeBoard({ id: "brd_ws", title: "Sync" });
      const store = createOwnerStore([baseBoard]);
      await store.openBoard("brd_ws", baseBoard);

      const ws = sockets[0]!;
      ws.dispatchEvent(new Event("open"));

      const el = createElement({ id: "local_1", type: "rectangle", x: 10, y: 10 });
      store.commitOps([{ op: "upsert", elements: [el] }]);
      expect(sentPayloads.length).toBe(1);

      // Simulate reconnect snapshot that does NOT include local_1 yet -> should replay local_1
      const serverSnapshot = makeBoard({ id: "brd_ws", title: "Sync", version: 2, elements: [] });
      ws.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({ type: "snapshot", board: serverSnapshot }),
        }),
      );

      expect(store.state.board!.elements.some((e) => e.id === "local_1")).toBe(true);
      expect(sentPayloads.length).toBe(2);
    } finally {
      (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = origWs;
    }
  });

  it("forks the current board from the top-bar Fork button and hides it in share mode", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    const orig = makeBoard({
      id: "brd_orig",
      title: "System Design",
      elements: [createElement({ id: "r1", type: "rectangle", x: 10, y: 10, label: "API" })],
    });
    const forked = makeBoard({
      id: "brd_fork",
      title: "System Design (Copy)",
      elements: orig.elements,
      updatedAt: 5000,
    });

    const forkSpy = vi.spyOn(api, "forkBoard").mockResolvedValue({ board: forked });
    vi.spyOn(api, "listBoards").mockResolvedValue({ boards: [orig, forked].map(makeSummary) });

    const store = createOwnerStore([orig]);
    const root = document.createElement("div");
    document.body.appendChild(root);
    mountApp(root, store);

    const forkBtn = root.querySelector('button[aria-label="Fork board"]') as HTMLButtonElement | null;
    expect(forkBtn).not.toBeNull();
    forkBtn!.click();

    await new Promise((r) => setTimeout(r, 0));

    expect(forkSpy).toHaveBeenCalledWith("brd_orig", undefined);
    expect(store.state.board?.id).toBe("brd_fork");
    expect((root.querySelector(".title-input") as HTMLInputElement).value).toBe(
      "System Design (Copy)",
    );
    expect(store.state.toast?.text).toBe('Forked "System Design (Copy)"');

    store.setState({ mode: "share" });
    expect(root.querySelector('button[aria-label="Fork board"]')).toBeNull();

    store.setState({ authenticated: false });
  });

  it("forks a specific board from the Ctrl+K board picker without opening the original board", async () => {
    const b1 = makeBoard({ id: "brd_1", title: "Current Board", updatedAt: 3000 });
    const b2 = makeBoard({ id: "brd_2", title: "Target Board", updatedAt: 2000 });
    const forkedB2 = makeBoard({ id: "brd_2_copy", title: "Target Board (Copy)", updatedAt: 4000 });

    const getBoardSpy = vi.spyOn(api, "getBoard");
    const forkSpy = vi.spyOn(api, "forkBoard").mockResolvedValue({ board: forkedB2 });
    vi.spyOn(api, "listBoards").mockResolvedValue({
      boards: [b1, b2, forkedB2].map(makeSummary),
    });

    const store = createOwnerStore([b1, b2]);
    store.setState({ modal: "boards" });
    const picker = renderModal(store)!;

    const forkBtn = picker.querySelector(
      'button[aria-label="Fork Target Board"]',
    ) as HTMLButtonElement | null;
    expect(forkBtn).not.toBeNull();
    forkBtn!.click();

    await new Promise((r) => setTimeout(r, 0));

    expect(forkSpy).toHaveBeenCalledWith("brd_2", undefined);
    expect(getBoardSpy).not.toHaveBeenCalled();
    expect(store.state.modal).toBeNull();
    expect(store.state.board?.id).toBe("brd_2_copy");
    expect(store.state.toast?.text).toBe('Forked "Target Board (Copy)"');
  });
});
