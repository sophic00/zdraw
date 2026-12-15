import { parseMermaidToShapes } from "../../shared/mermaid";
import {
  FILL_PALETTE,
  fitTextBox,
  INK_PALETTE,
  SKETCH_DEFAULTS,
  TEXT_SIZE_PRESETS,
  type CanvasElement,
  type FillStyle,
  type FontFamily,
  type TextAlign,
} from "../../shared/schema";
import { CanvasController } from "../canvas/controller";
import { CanvasRenderer } from "../canvas/renderer";
import type { AppState, Store, ToolId } from "../state";
import { clear, h } from "./dom";
import { exportJson, exportPng, exportSvg } from "./export";
import { icons } from "./icons";
import { convertMermaidToShapes } from "./mermaid-actions";
import { renderModal } from "./modals";

const TOOLS: Array<{ id: ToolId; title: string; key: string; icon: () => SVGSVGElement }> = [
  { id: "select", title: "Select", key: "V", icon: icons.select },
  { id: "pan", title: "Pan", key: "H", icon: icons.pan },
  { id: "rectangle", title: "Rectangle", key: "R", icon: icons.rectangle },
  { id: "ellipse", title: "Ellipse", key: "O", icon: icons.ellipse },
  { id: "diamond", title: "Diamond", key: "D", icon: icons.diamond },
  { id: "arrow", title: "Arrow", key: "A", icon: icons.arrow },
  { id: "freedraw", title: "Draw", key: "P", icon: icons.freedraw },
  { id: "text", title: "Text", key: "T", icon: icons.text },
  { id: "frame", title: "Frame", key: "F", icon: icons.frame },
];

function getModalRenderKey(st: AppState): string {
  if (!st.modal) return "";
  if (st.modal === "mermaid") return `mermaid:${st.editingMermaidId ?? "new"}`;
  if (st.modal === "agent") return `agent:${st.board?.id ?? ""}`;
  if (st.modal === "share") return `share:${st.board?.id ?? ""}:${st.board?.shareToken ?? ""}`;
  return `boards:${st.board?.id ?? ""}:${st.boards.map((b) => `${b.id}:${b.title}:${b.elementCount}`).join("|")}`;
}

function getInspectorRenderKey(st: AppState, selected: CanvasElement[]): string {
  return `${st.board?.id ?? ""}|${selected
    .map((el) =>
      [
        el.id,
        el.type,
        el.stroke,
        el.fill,
        el.fillStyle,
        el.strokeWidth,
        el.roughness,
        el.fontFamily,
        el.fontSize,
        el.label ?? "",
        el.type === "text" ? `${el.text}:${el.align}` : "",
        el.type === "arrow" ? `${el.routing}:${el.dashed}` : "",
        el.type === "mermaid" ? el.code : "",
      ].join(":"),
    )
    .join("|")}`;
}

const SYNC_LABELS: Record<AppState["wsStatus"], string> = {
  live: "Live",
  connecting: "Connecting",
  reconnecting: "Reconnecting",
  offline: "Offline",
};

export function mountApp(root: HTMLElement, store: Store): void {
  const renderer = new CanvasRenderer();
  let controller: CanvasController | null = null;
  let exportMenuOpen = false;
  let lastModalKey = "";
  let lastTopBarKey = "";
  let lastEmptyHintKey = "";
  let lastToolRailKey = "";
  let lastInspectorKey = "";
  let lastBottomBarKey = "";
  let lastToastKey = "";

  let titleInputRef: HTMLInputElement | null = null;
  let syncPillRef: HTMLSpanElement | null = null;
  let syncLabelRef: HTMLSpanElement | null = null;
  let zoomLabelRef: HTMLButtonElement | null = null;

  // Persistent canvas stage so re-renders of HUD never tear down the canvas or active modal
  const workspace = h("div", { className: "workspace" });
  const canvasEl = h("canvas", { className: "canvas-el" });
  const mermaidLayer = h("div", { className: "mermaid-layer" });
  const hudRoot = h("div", { className: "hud-root" });
  const modalRoot = h("div", { className: "modal-root" });

  const topBarSlot = h("div", { className: "hud-slot" });
  const emptyHintSlot = h("div", { className: "hud-slot" });
  const toolRailSlot = h("div", { className: "hud-slot" });
  const inspectorSlot = h("div", { className: "hud-slot" });
  const bottomBarSlot = h("div", { className: "hud-slot" });
  const toastSlot = h("div", { className: "hud-slot" });
  hudRoot.appendChild(topBarSlot);
  hudRoot.appendChild(emptyHintSlot);
  hudRoot.appendChild(toolRailSlot);
  hudRoot.appendChild(inspectorSlot);
  hudRoot.appendChild(bottomBarSlot);
  hudRoot.appendChild(toastSlot);

  workspace.appendChild(canvasEl);
  workspace.appendChild(mermaidLayer);
  workspace.appendChild(hudRoot);
  workspace.appendChild(modalRoot);

  function resetHudSlots() {
    lastModalKey = "";
    lastTopBarKey = "";
    lastEmptyHintKey = "";
    lastToolRailKey = "";
    lastInspectorKey = "";
    lastBottomBarKey = "";
    lastToastKey = "";
    exportMenuOpen = false;
    titleInputRef = null;
    syncPillRef = null;
    syncLabelRef = null;
    zoomLabelRef = null;
    clear(modalRoot);
    clear(topBarSlot);
    clear(emptyHintSlot);
    clear(toolRailSlot);
    clear(inspectorSlot);
    clear(bottomBarSlot);
    clear(toastSlot);
  }

  function syncModal(st: AppState) {
    const nextKey = getModalRenderKey(st);
    if (nextKey === lastModalKey) return;
    lastModalKey = nextKey;
    clear(modalRoot);
    const modal = renderModal(store);
    if (modal) modalRoot.appendChild(modal);
  }

  function syncTopBar(st: AppState) {
    const isOwner = st.mode === "owner";
    const board = st.board;
    const nextKey = `${st.mode}:${st.theme}:${board?.id ?? ""}`;
    if (nextKey !== lastTopBarKey) {
      lastTopBarKey = nextKey;
      clear(topBarSlot);

      const titleInput = h("input", {
        className: "title-input",
        type: "text",
        maxlength: "160",
        disabled: !isOwner,
        "aria-label": "Board title",
      });
      titleInput.addEventListener("change", () => {
        const curBoard = store.state.board;
        const next = titleInput.value.trim().slice(0, 160);
        if (!next || !curBoard) return;
        titleInput.value = next;
        store.commitOps([{ op: "set_meta", title: next }], false);
      });
      titleInputRef = titleInput;

      const syncDot = h("span", { className: "sync-dot" });
      const syncLabel = h("span", { className: "sync-label" });
      const syncPill = h("span", null, syncDot, syncLabel);
      syncPillRef = syncPill;
      syncLabelRef = syncLabel;

      const topLeft = h("div", { className: "board-title" }, titleInput, syncPill);

      const topRight = h(
        "div",
        { className: "top-actions" },
        isOwner
          ? h(
              "button",
              {
                className: "btn btn-expand",
                "aria-label": "Mermaid",
                onClick: () => store.setState({ modal: "mermaid", editingMermaidId: null }),
              },
              icons.mermaid(),
              h("span", { className: "btn-label" }, "Mermaid"),
            )
          : h("span", { className: "readonly-pill" }, "Read-only"),
        isOwner &&
          h(
            "button",
            {
              className: "btn btn-expand",
              title: "Fork board (make a copy)",
              "aria-label": "Fork board",
              onClick: () =>
                void store.forkBoard().catch((err) => {
                  store.showToast(err instanceof Error ? err.message : "Failed to fork board");
                }),
            },
            icons.fork(),
            h("span", { className: "btn-label" }, "Fork"),
          ),
        isOwner &&
          h(
            "button",
            {
              className: "btn btn-expand",
              "aria-label": "Share",
              onClick: () => store.setState({ modal: "share" }),
            },
            icons.share(),
            h("span", { className: "btn-label" }, "Share"),
          ),
        isOwner &&
          h(
            "button",
            {
              className: "btn btn-expand",
              "aria-label": "Agent",
              onClick: () => store.setState({ modal: "agent" }),
            },
            icons.agent(),
            h("span", { className: "btn-label" }, "Agent"),
          ),
        h(
          "button",
          {
            className: "btn btn-icon",
            title: st.theme === "light" ? "Switch to dark mode" : "Switch to light mode",
            "aria-label": "Toggle color theme",
            onClick: () => store.toggleTheme(),
          },
          st.theme === "light" ? icons.moon() : icons.sun(),
        ),
        isOwner &&
          h(
            "button",
            {
              className: "btn btn-icon",
              title: "Sign out",
              "aria-label": "Sign out",
              onClick: () => void store.logout(),
            },
            icons.logout(),
          ),
      );

      topBarSlot.appendChild(h("div", { className: "top-bar" }, topLeft, topRight));
    }

    if (titleInputRef && document.activeElement !== titleInputRef) {
      const nextTitle = board?.title ?? "Untitled Board";
      if (titleInputRef.value !== nextTitle) {
        titleInputRef.value = nextTitle;
      }
    }
    if (syncPillRef && syncLabelRef) {
      const label = SYNC_LABELS[st.wsStatus];
      syncPillRef.className = `sync-pill sync-${st.wsStatus}`;
      syncPillRef.title = `Sync status: ${label}`;
      syncPillRef.setAttribute("aria-label", `Sync status: ${label}`);
      if (syncLabelRef.textContent !== label) {
        syncLabelRef.textContent = label;
      }
    }
  }

  function syncEmptyHint(st: AppState) {
    const board = st.board;
    const show = Boolean(board && board.elements.length === 0);
    const nextKey = show ? `${st.mode}:empty` : "";
    if (nextKey === lastEmptyHintKey) return;
    lastEmptyHintKey = nextKey;
    clear(emptyHintSlot);
    if (!show) return;
    emptyHintSlot.appendChild(
      h(
        "div",
        { className: "empty-hint" },
        h("h2", null, "Blank canvas"),
        h(
          "p",
          null,
          st.mode === "owner"
            ? "Pick a shape from the rail, paste Mermaid with Ctrl+V, or connect your AI agent via /mcp."
            : "This shared board has no elements yet.",
        ),
      ),
    );
  }

  function syncToolRail(st: AppState) {
    const isOwner = st.mode === "owner";
    const nextKey = isOwner ? `owner:${st.tool}` : "";
    if (nextKey === lastToolRailKey) return;
    lastToolRailKey = nextKey;
    clear(toolRailSlot);
    if (!isOwner) return;
    toolRailSlot.appendChild(
      h(
        "div",
        { className: "island tool-rail", role: "toolbar", "aria-label": "Drawing tools" },
        ...TOOLS.map((t) =>
          h(
            "button",
            {
              className: `tool-btn${st.tool === t.id ? " active" : ""}`,
              title: `${t.title} (${t.key})`,
              "aria-label": t.title,
              onClick: () => store.setState({ tool: t.id }),
            },
            t.icon(),
            h("span", { className: "tool-kbd" }, t.key),
          ),
        ),
      ),
    );
  }

  function syncInspector(st: AppState) {
    const isOwner = st.mode === "owner";
    const board = st.board;
    const selected =
      isOwner && board && st.selectedIds.size > 0
        ? board.elements.filter((el) => st.selectedIds.has(el.id))
        : [];
    const nextKey = selected.length > 0 ? getInspectorRenderKey(st, selected) : "";
    if (nextKey === lastInspectorKey) return;
    lastInspectorKey = nextKey;
    clear(inspectorSlot);
    if (selected.length > 0 && controller) {
      inspectorSlot.appendChild(renderInspector(store, controller, selected));
    }
  }

  function syncBottomBar(st: AppState) {
    const isOwner = st.mode === "owner";
    const isSketch = st.defaults.roughness > 0.1;
    const hasBoard = Boolean(st.board);
    const nextKey = `${st.mode}:${st.board?.id ?? ""}:${isSketch}:${st.undoStack.length === 0}:${st.redoStack.length === 0}:${exportMenuOpen}:${hasBoard}`;
    const zoomText = `${Math.round(st.camera.zoom * 100)}%`;

    if (nextKey === lastBottomBarKey) {
      if (zoomLabelRef && zoomLabelRef.textContent !== zoomText) {
        zoomLabelRef.textContent = zoomText;
      }
      return;
    }

    lastBottomBarKey = nextKey;
    clear(bottomBarSlot);

    const exportWrap = h("div", { className: "export-wrap" });
    const exportBtn = h(
      "button",
      {
        className: "btn",
        onClick: () => {
          exportMenuOpen = !exportMenuOpen;
          renderHud();
        },
      },
      icons.download(),
      h("span", { className: "btn-label-hide-sm" }, "Export"),
    );
    exportWrap.appendChild(exportBtn);

    if (exportMenuOpen && st.board) {
      exportWrap.appendChild(
        h(
          "div",
          { className: "island dropdown-menu" },
          h(
            "button",
            {
              className: "dropdown-item",
              onClick: () => {
                exportMenuOpen = false;
                if (store.state.board) void exportSvg(store.state.board, store.state.theme);
                renderHud();
              },
            },
            "Export SVG",
          ),
          h(
            "button",
            {
              className: "dropdown-item",
              onClick: () => {
                exportMenuOpen = false;
                if (store.state.board) void exportPng(store.state.board, store.state.theme);
                renderHud();
              },
            },
            "Export PNG",
          ),
          h(
            "button",
            {
              className: "dropdown-item",
              onClick: () => {
                exportMenuOpen = false;
                if (store.state.board) exportJson(store.state.board);
                renderHud();
              },
            },
            "Export JSON",
          ),
        ),
      );
    }

    const zoomLabelBtn = h(
      "button",
      {
        className: "btn zoom-label",
        title: "Reset zoom",
        onClick: () => store.setState({ camera: { ...store.state.camera, zoom: 1 } }),
      },
      zoomText,
    );
    zoomLabelRef = zoomLabelBtn;

    const bottomBar = h(
      "div",
      { className: "island bottom-bar" },
      h(
        "button",
        {
          className: "btn btn-icon",
          title: "Zoom out (-)",
          "aria-label": "Zoom out",
          onClick: () => store.zoomAt(1 / 1.15),
        },
        "−",
      ),
      zoomLabelBtn,
      h(
        "button",
        {
          className: "btn btn-icon",
          title: "Zoom in (+)",
          "aria-label": "Zoom in",
          onClick: () => store.zoomAt(1.15),
        },
        "+",
      ),
      h(
        "button",
        {
          className: "btn btn-icon",
          title: "Fit to content (0)",
          "aria-label": "Fit to content",
          onClick: () => store.fitToContent(),
        },
        icons.fit(),
      ),
      isOwner && h("div", { className: "divider-v" }),
      isOwner &&
        h(
          "button",
          {
            className: `btn${isSketch ? " btn-active" : ""}`,
            title: "Toggle hand-drawn sketch vs crisp geometry",
            onClick: () =>
              store.setState({
                defaults: {
                  ...store.state.defaults,
                  roughness: store.state.defaults.roughness > 0.1 ? 0 : SKETCH_DEFAULTS.roughness,
                },
              }),
          },
          isSketch ? "Sketch" : "Crisp",
        ),
      isOwner && h("div", { className: "divider-v" }),
      isOwner &&
        h(
          "button",
          {
            className: "btn btn-icon",
            disabled: st.undoStack.length === 0,
            title: "Undo (Ctrl+Z)",
            "aria-label": "Undo",
            onClick: () => store.undo(),
          },
          icons.undo(),
        ),
      isOwner &&
        h(
          "button",
          {
            className: "btn btn-icon",
            disabled: st.redoStack.length === 0,
            title: "Redo (Ctrl+Shift+Z)",
            "aria-label": "Redo",
            onClick: () => store.redo(),
          },
          icons.redo(),
        ),
      h("div", { className: "divider-v" }),
      exportWrap,
    );

    bottomBarSlot.appendChild(bottomBar);
  }

  function syncToast(st: AppState) {
    const nextKey = st.toast ? `${st.toast.text}:${Boolean(st.toast.accent)}` : "";
    if (nextKey === lastToastKey) return;
    lastToastKey = nextKey;
    clear(toastSlot);
    if (st.toast) {
      toastSlot.appendChild(
        h("div", { className: `toast${st.toast.accent ? " accent" : ""}` }, st.toast.text),
      );
    }
  }

  function renderHud() {
    const st = store.state;

    if (!st.authChecked) {
      resetHudSlots();
      clear(root);
      root.appendChild(
        h(
          "div",
          { className: "auth-screen" },
          h("div", { className: "island auth-card" }, h("p", null, "Loading zdraw...")),
        ),
      );
      return;
    }

    if (!st.authenticated && st.mode === "owner") {
      resetHudSlots();
      controller?.destroy();
      controller = null;
      clear(root);
      root.appendChild(renderAuthScreen(store));
      return;
    }

    if (st.mode === "share" && st.error && !st.board) {
      resetHudSlots();
      controller?.destroy();
      controller = null;
      clear(root);
      root.appendChild(
        h(
          "div",
          { className: "auth-screen" },
          h(
            "div",
            { className: "island auth-card" },
            h("h1", null, "Share link unavailable"),
            h("p", null, st.error),
          ),
        ),
      );
      return;
    }

    if (root.firstChild !== workspace) {
      clear(root);
      root.appendChild(workspace);
    }
    if (!controller) {
      controller = new CanvasController(canvasEl, mermaidLayer, renderer, store);
    }

    syncTopBar(st);
    syncEmptyHint(st);
    syncToolRail(st);
    syncInspector(st);
    syncBottomBar(st);
    syncToast(st);
    syncModal(st);
  }

  store.subscribe(renderHud);
  renderHud();
}

function renderInspector(
  store: Store,
  controller: CanvasController,
  selected: CanvasElement[],
): HTMLElement {
  const first = selected[0]!;
  const ids = selected.map((s) => s.id);
  const patchAll = (changes: Record<string, unknown>) => {
    store.commitOps(ids.map((id) => ({ op: "patch", id, changes })));
  };
  const patchEach = (fn: (el: CanvasElement) => Record<string, unknown> | null) => {
    const ops = selected.flatMap((el) => {
      const changes = fn(el);
      return changes ? [{ op: "patch" as const, id: el.id, changes }] : [];
    });
    if (ops.length > 0) store.commitOps(ops);
  };

  const allMermaid = selected.every((s) => s.type === "mermaid");
  const singleMermaid = selected.length === 1 && first.type === "mermaid" ? first : null;
  const canConvertMermaid = singleMermaid ? parseMermaidToShapes(singleMermaid.code).ok : false;
  const hasText = selected.some((el) => el.type === "text" || (el.label ?? "").trim() !== "");
  const allText = selected.every((el) => el.type === "text");

  return h(
    "aside",
    { className: "island inspector", "aria-label": "Element style" },
    singleMermaid &&
      h(
        "div",
        { className: "insp-section" },
        h("span", { className: "insp-label" }, "Mermaid diagram"),
        h(
          "button",
          {
            className: "btn btn-primary",
            style: "width:100%;",
            onClick: () => store.setState({ modal: "mermaid", editingMermaidId: singleMermaid.id }),
          },
          icons.mermaid(),
          "Edit Mermaid code",
        ),
        canConvertMermaid &&
          h(
            "button",
            {
              className: "btn",
              style: "width:100%;border:1px solid var(--border);",
              onClick: () => convertMermaidToShapes(store, singleMermaid.code, singleMermaid),
            },
            "Convert to editable shapes",
          ),
      ),
    !allMermaid &&
      h(
        "div",
        { className: "insp-section" },
        h("span", { className: "insp-label" }, "Stroke"),
        h(
          "div",
          { className: "swatch-row" },
          ...INK_PALETTE.map((c) =>
            h("button", {
              className: `swatch${first.stroke === c.value ? " active" : ""}`,
              style: `background:${c.value};`,
              title: c.name,
              "aria-label": `Stroke ${c.name}`,
              onClick: () => {
                store.setState({ defaults: { ...store.state.defaults, stroke: c.value } });
                patchAll({ stroke: c.value });
              },
            }),
          ),
        ),
      ),
    !allMermaid &&
      !allText &&
      h(
        "div",
        { className: "insp-section" },
        h("span", { className: "insp-label" }, "Fill"),
        h(
          "div",
          { className: "swatch-row" },
          ...FILL_PALETTE.map((c) =>
            h("button", {
              className: `swatch${c.value === "transparent" ? " swatch-transparent" : ""}${first.fill === c.value ? " active" : ""}`,
              style: c.value === "transparent" ? "" : `background:${c.value};`,
              title: c.name,
              "aria-label": `Fill ${c.name}`,
              onClick: () => {
                store.setState({ defaults: { ...store.state.defaults, fill: c.value } });
                patchAll({ fill: c.value });
              },
            }),
          ),
        ),
        h(
          "div",
          { className: "seg-group" },
          ...(
            [
              { label: "Hatch", value: "hachure" },
              { label: "Cross", value: "cross-hatch" },
              { label: "Solid", value: "solid" },
            ] as Array<{ label: string; value: FillStyle }>
          ).map((opt) =>
            h(
              "button",
              {
                className: `seg-btn${first.fillStyle === opt.value ? " active" : ""}`,
                onClick: () => {
                  store.setState({ defaults: { ...store.state.defaults, fillStyle: opt.value } });
                  patchAll({ fillStyle: opt.value });
                },
              },
              opt.label,
            ),
          ),
        ),
      ),
    !allMermaid &&
      !allText &&
      h(
        "div",
        { className: "insp-section" },
        h("span", { className: "insp-label" }, "Stroke width & feel"),
        h(
          "div",
          { className: "seg-group" },
          ...[
            { label: "S", w: 1.5 },
            { label: "M", w: 2 },
            { label: "L", w: 3.5 },
          ].map((opt) =>
            h(
              "button",
              {
                className: `seg-btn${first.strokeWidth === opt.w ? " active" : ""}`,
                onClick: () => {
                  store.setState({ defaults: { ...store.state.defaults, strokeWidth: opt.w } });
                  patchAll({ strokeWidth: opt.w });
                },
              },
              opt.label,
            ),
          ),
        ),
        h(
          "div",
          { className: "seg-group" },
          h(
            "button",
            {
              className: `seg-btn${first.roughness > 0.1 ? " active" : ""}`,
              onClick: () => patchAll({ roughness: SKETCH_DEFAULTS.roughness }),
            },
            "Sketch",
          ),
          h(
            "button",
            {
              className: `seg-btn${first.roughness <= 0.1 ? " active" : ""}`,
              onClick: () => patchAll({ roughness: 0 }),
            },
            "Crisp",
          ),
        ),
      ),
    !allMermaid &&
      h(
        "div",
        { className: "insp-section" },
        h("span", { className: "insp-label" }, "Font"),
        h(
          "div",
          { className: "seg-group" },
          ...(
            [
              { label: "Hand", value: "hand" },
              { label: "Sans", value: "sans" },
              { label: "Mono", value: "mono" },
            ] as Array<{ label: string; value: FontFamily }>
          ).map((opt) =>
            h(
              "button",
              {
                className: `seg-btn${first.fontFamily === opt.value ? " active" : ""}`,
                onClick: () => {
                  store.setState({ defaults: { ...store.state.defaults, fontFamily: opt.value } });
                  patchEach((el) =>
                    el.type === "text"
                      ? { fontFamily: opt.value, ...fitTextBox(el.text, el.fontSize, opt.value) }
                      : { fontFamily: opt.value },
                  );
                },
              },
              opt.label,
            ),
          ),
        ),
      ),
    !allMermaid &&
      hasText &&
      h(
        "div",
        { className: "insp-section" },
        h("span", { className: "insp-label" }, "Text size"),
        h(
          "div",
          { className: "seg-group" },
          ...TEXT_SIZE_PRESETS.map((p) =>
            h(
              "button",
              {
                className: `seg-btn${first.fontSize === p.size ? " active" : ""}`,
                "aria-label": `Font size ${p.size}`,
                title: `${p.size}px`,
                onClick: () =>
                  patchEach((el) =>
                    el.type === "text"
                      ? { x: el.x, y: el.y, ...fitTextBox(el.text, p.size, el.fontFamily) }
                      : { fontSize: p.size },
                  ),
              },
              p.label,
            ),
          ),
        ),
        allText && h("span", { className: "insp-label" }, "Align"),
        allText &&
          h(
            "div",
            { className: "seg-group" },
            ...(
              [
                { label: "Left", value: "left" },
                { label: "Center", value: "center" },
                { label: "Right", value: "right" },
              ] as Array<{ label: string; value: TextAlign }>
            ).map((opt) =>
              h(
                "button",
                {
                  className: `seg-btn${first.type === "text" && first.align === opt.value ? " active" : ""}`,
                  "aria-label": `Align ${opt.value}`,
                  onClick: () => patchAll({ align: opt.value }),
                },
                opt.label,
              ),
            ),
          ),
      ),
    first.type === "arrow" &&
      h(
        "div",
        { className: "insp-section" },
        h("span", { className: "insp-label" }, "Connector"),
        h(
          "div",
          { className: "seg-group" },
          ...(["straight", "curved", "orthogonal"] as const).map((r) =>
            h(
              "button",
              {
                className: `seg-btn${first.routing === r ? " active" : ""}`,
                onClick: () => patchAll({ routing: r }),
              },
              r === "straight" ? "Line" : r === "curved" ? "Curve" : "Elbow",
            ),
          ),
        ),
        h(
          "button",
          {
            className: `btn${first.dashed ? " btn-active" : ""}`,
            onClick: () => patchAll({ dashed: !first.dashed }),
          },
          first.dashed ? "Dashed: On" : "Dashed: Off",
        ),
      ),
    h(
      "div",
      { className: "insp-section" },
      h(
        "div",
        { style: "display:flex;gap:6px;" },
        h(
          "button",
          {
            className: "btn",
            style: "flex:1;border:1px solid var(--border);",
            onClick: () => controller.duplicateSelected(),
          },
          "Duplicate",
        ),
        h(
          "button",
          {
            className: "btn btn-danger",
            style: "flex:1;border:1px solid var(--border);",
            onClick: () => {
              store.commitOps([{ op: "delete", ids }]);
              store.setState({ selectedIds: new Set() });
            },
          },
          "Delete",
        ),
      ),
    ),
  );
}

function renderAuthScreen(store: Store): HTMLElement {
  const input = h("input", {
    className: "field-input",
    type: "password",
    placeholder: "Enter ZDRAW_TOKEN",
    "aria-label": "Access token",
  });
  const errEl = h("div", { className: "error-text" });
  const submitBtn = h("button", { className: "btn btn-primary", type: "submit" }, "Sign in");

  const form = h(
    "form",
    {
      style: "display:flex;flex-direction:column;gap:12px;",
      onSubmit: (e: SubmitEvent) => {
        e.preventDefault();
        errEl.textContent = "";
        void store.login(input.value).catch((err) => {
          errEl.textContent = err instanceof Error ? err.message : "Invalid token";
        });
      },
    },
    input,
    errEl,
    submitBtn,
  );

  const isLocal = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";

  return h(
    "div",
    { className: "auth-screen" },
    h(
      "div",
      { className: "island auth-card" },
      h("h1", null, "zdraw"),
      h(
        "p",
        null,
        store.state.authConfigured
          ? "Sign in with your self-hosted access token to open your boards."
          : "ZDRAW_TOKEN is not configured yet. Add it via `wrangler secret put ZDRAW_TOKEN` or `.dev.vars`.",
      ),
      form,
      isLocal &&
        h(
          "div",
          { className: "muted-text" },
          "Local dev default in .dev.vars: ",
          h("code", null, "dev-local-token"),
        ),
    ),
  );
}
