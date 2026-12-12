import { dedupeElementIds, parseMermaidToShapes } from "../../shared/mermaid";
import { FILL_PALETTE, INK_PALETTE, type CanvasElement, type FillStyle, type FontFamily } from "../../shared/schema";
import { CanvasController } from "../canvas/controller";
import { CanvasRenderer } from "../canvas/renderer";
import { api } from "../api";
import type { Store, ToolId } from "../state";
import { renderBoardsDrawer } from "./boards-drawer";
import { clear, h } from "./dom";
import { exportJson, exportPng, exportSvg } from "./export";
import { icons } from "./icons";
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

export function mountApp(root: HTMLElement, store: Store): void {
  const renderer = new CanvasRenderer();
  let controller: CanvasController | null = null;
  let exportMenuOpen = false;

  // Persistent canvas stage so re-renders of HUD never tear down the canvas
  const workspace = h("div", { className: "workspace" });
  const canvasEl = h("canvas", { className: "canvas-el" }) as HTMLCanvasElement;
  const mermaidLayer = h("div", { className: "mermaid-layer" });
  const hudRoot = h("div", { className: "hud-root" });

  workspace.appendChild(canvasEl);
  workspace.appendChild(mermaidLayer);
  workspace.appendChild(hudRoot);

  function renderHud() {
    const st = store.state;

    // Wait for auth check
    if (!st.authChecked) {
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

    // Auth gate
    if (!st.authenticated && st.mode === "owner") {
      controller?.destroy();
      controller = null;
      clear(root);
      root.appendChild(renderAuthScreen(store));
      return;
    }

    // Share error screen
    if (st.mode === "share" && st.error && !st.board) {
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

    // Ensure workspace + controller mounted
    if (root.firstChild !== workspace) {
      clear(root);
      root.appendChild(workspace);
    }
    if (!controller) {
      controller = new CanvasController(canvasEl, mermaidLayer, renderer, store);
    }

    clear(hudRoot);

    const isOwner = st.mode === "owner";
    const board = st.board;

    // Top bar
    const titleInput = h("input", {
      className: "title-input",
      type: "text",
      value: board?.title ?? "Untitled Board",
      disabled: !isOwner,
      "aria-label": "Board title",
    }) as HTMLInputElement;
    titleInput.value = board?.title ?? "Untitled Board";
    titleInput.addEventListener("change", () => {
      const next = titleInput.value.trim();
      if (!next || !board) return;
      store.commitOps([{ op: "set_meta", title: next }], false);
      void api.patchBoard(board.id, { title: next }).then(() => store.refreshBoards());
    });

    const syncLabel =
      st.wsStatus === "live"
        ? "Live"
        : st.wsStatus === "reconnecting"
          ? "Syncing"
          : "Offline";

    const topLeft = h(
      "div",
      { className: "island pill" },
      isOwner &&
        h(
          "button",
          {
            className: "btn",
            onClick: () => store.setState({ drawerOpen: true }),
          },
          icons.boards(),
          h("span", { className: "btn-label-hide-sm" }, "Boards"),
        ),
      isOwner && h("div", { className: "divider-v" }),
      titleInput,
      h(
        "div",
        { className: "sync-badge", title: `WebSocket: ${syncLabel}` },
        h("span", { className: `sync-dot ${st.wsStatus}` }),
        h("span", { className: "sync-text" }, syncLabel),
      ),
    );

    const topRight = h(
      "div",
      { className: "island pill" },
      isOwner
        ? h(
            "button",
            {
              className: "btn",
              onClick: () => store.setState({ modal: "mermaid", editingMermaidId: null }),
            },
            icons.mermaid(),
            h("span", { className: "btn-label-hide-sm" }, "Mermaid"),
          )
        : h("span", { className: "readonly-pill" }, "Read-only"),
      isOwner &&
        h(
          "button",
          {
            className: "btn",
            onClick: () => store.setState({ modal: "share" }),
          },
          icons.share(),
          h("span", { className: "btn-label-hide-sm" }, "Share"),
        ),
      isOwner &&
        h(
          "button",
          {
            className: "btn",
            onClick: () => store.setState({ modal: "agent" }),
          },
          icons.agent(),
          h("span", { className: "btn-label-hide-sm" }, "Agent"),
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

    hudRoot.appendChild(h("div", { className: "top-bar" }, topLeft, topRight));

    // Empty hint
    if (board && board.elements.length === 0) {
      hudRoot.appendChild(
        h(
          "div",
          { className: "empty-hint" },
          h("h2", null, "Blank canvas"),
          h(
            "p",
            null,
            isOwner
              ? "Pick a shape from the rail, paste Mermaid with Ctrl+V, or connect your AI agent via /mcp."
              : "This shared board has no elements yet.",
          ),
        ),
      );
    }

    // Left tool rail (owner only)
    if (isOwner) {
      hudRoot.appendChild(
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

    // Contextual Inspector (only when 1+ element selected in owner mode)
    if (isOwner && board && st.selectedIds.size > 0) {
      const selected = board.elements.filter((el) => st.selectedIds.has(el.id));
      if (selected.length > 0) {
        hudRoot.appendChild(renderInspector(store, controller, selected));
      }
    }

    // Bottom bar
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

    if (exportMenuOpen && board) {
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
                exportSvg(board, st.theme);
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
                void exportPng(board, st.theme);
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
                exportJson(board);
                renderHud();
              },
            },
            "Export JSON",
          ),
        ),
      );
    }

    const isSketch = st.defaults.roughness > 0.1;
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
      h(
        "button",
        {
          className: "btn zoom-label",
          title: "Reset zoom",
          onClick: () => store.setState({ camera: { ...st.camera, zoom: 1 } }),
        },
        `${Math.round(st.camera.zoom * 100)}%`,
      ),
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
                defaults: { ...st.defaults, roughness: isSketch ? 0 : 1.5 },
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

    hudRoot.appendChild(bottomBar);

    if (st.toast) {
      hudRoot.appendChild(
        h("div", { className: `toast${st.toast.accent ? " accent" : ""}` }, st.toast.text),
      );
    }

    const drawer = renderBoardsDrawer(store);
    if (drawer) hudRoot.appendChild(drawer);

    const modal = renderModal(store);
    if (modal) hudRoot.appendChild(modal);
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

  const hasArrow = selected.some((s) => s.type === "arrow");
  const allMermaid = selected.every((s) => s.type === "mermaid");
  const singleMermaid = selected.length === 1 && first.type === "mermaid" ? first : null;
  const canConvertMermaid = singleMermaid ? parseMermaidToShapes(singleMermaid.code).ok : false;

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
              onClick: () => {
                const parsed = parseMermaidToShapes(singleMermaid.code, {
                  origin: { x: Math.round(singleMermaid.x), y: Math.round(singleMermaid.y) },
                  style: store.state.defaults.roughness > 0.1 ? "sketch" : "crisp",
                });
                if (!parsed.ok) return;
                const existingIds = new Set(
                  (store.state.board?.elements ?? [])
                    .filter((el) => el.id !== singleMermaid.id)
                    .map((el) => el.id),
                );
                const converted = dedupeElementIds(parsed.elements, existingIds);
                store.commitOps([
                  { op: "delete", ids: [singleMermaid.id] },
                  { op: "upsert", elements: converted },
                ]);
                store.setState({ selectedIds: new Set(converted.map((el) => el.id)) });
                store.showToast("Converted to editable shapes", true);
              },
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
                className: `seg-btn${(first.fillStyle ?? "hachure") === opt.value ? " active" : ""}`,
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
              onClick: () => patchAll({ roughness: 1.5 }),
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
                className: `seg-btn${(first.fontFamily ?? "hand") === opt.value ? " active" : ""}`,
                onClick: () => {
                  store.setState({ defaults: { ...store.state.defaults, fontFamily: opt.value } });
                  patchAll({ fontFamily: opt.value });
                },
              },
              opt.label,
            ),
          ),
        ),
      ),
    hasArrow &&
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
  }) as HTMLInputElement;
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
