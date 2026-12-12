import { render as renderPele } from "pele";
import { parseMermaidToShapes } from "../../shared/mermaid";
import { createElement, seedFromId, type MermaidElement } from "../../shared/schema";
import { api } from "../api";
import { sketchifyMermaidSvg } from "../canvas/rough-svg";
import type { Store } from "../state";
import { renderBoardPicker, resetBoardPickerSession } from "./board-picker";
import { clear, h } from "./dom";
import { icons } from "./icons";
import { convertMermaidToShapes } from "./mermaid-actions";

const MERMAID_PRESETS = {
  flowchart: `flowchart LR
  Client[Browser] --> Edge[Cloudflare Worker]
  Edge --> Auth{Authorized?}
  Auth -- Yes --> DO[(Durable Object SQLite)]
  Auth -- No --> Reject[401 Unauthorized]`,
  sequence: `sequenceDiagram
  participant Agent
  participant Worker as Cloudflare Worker
  participant DO as BoardDO (SQLite)
  participant UI as Browser Canvas
  Agent->>Worker: POST /mcp (layout_diagram)
  Worker->>DO: applyMutation(ops)
  DO-->>UI: WebSocket broadcast`,
  er: `erDiagram
  BOARD ||--o{ ELEMENT : contains
  BOARD {
    string id PK
    string title
    string share_token
  }
  ELEMENT {
    string id PK
    int z_index
    string data
  }`,
};

export function renderModal(store: Store): HTMLElement | null {
  const st = store.state;
  if (st.modal !== "boards") {
    resetBoardPickerSession();
  }
  if (!st.modal) return null;

  if (st.modal === "boards") return renderBoardPicker(store);
  if (st.modal === "mermaid") return renderMermaidModal(store);
  if (st.modal === "agent") return renderAgentModal(store);
  if (st.modal === "share") return renderShareModal(store);
  return null;
}

function wrapBackdrop(store: Store, modal: HTMLElement): HTMLElement {
  const backdrop = h(
    "div",
    {
      className: "backdrop",
      onClick: (e: MouseEvent) => {
        if (e.target === backdrop) {
          store.setState({ modal: null, editingMermaidId: null });
        }
      },
    },
    modal,
  );
  return backdrop;
}

function renderMermaidModal(store: Store): HTMLElement {
  const st = store.state;
  const editingEl = st.editingMermaidId
    ? st.board?.elements.find(
        (e): e is MermaidElement => e.id === st.editingMermaidId && e.type === "mermaid",
      )
    : undefined;

  let code = editingEl ? editingEl.code : MERMAID_PRESETS.flowchart;

  const textarea = h("textarea", {
    className: "code-box",
    rows: "10",
    spellcheck: "false",
  }) as HTMLTextAreaElement;
  textarea.value = code;

  const previewBox = h("div", { className: "mermaid-preview" });
  const hintBox = h("div", { className: "muted-text" });
  const shapesBtn = h(
    "button",
    { className: "btn", style: "border:1px solid var(--border);" },
    "Convert to editable shapes",
  );
  const blockBtn = h(
    "button",
    { className: "btn btn-primary" },
    editingEl ? "Save Mermaid block" : "Insert as Mermaid block",
  ) as HTMLButtonElement;

  let peleOk = false;
  let renderedSize = { width: 480, height: 320 };

  function updatePreview() {
    code = textarea.value;
    clear(previewBox);
    try {
      const res = renderPele(code);
      peleOk = true;
      renderedSize = {
        width: Math.max(240, Math.ceil(res.width) + 24),
        height: Math.max(160, Math.ceil(res.height) + 24),
      };
      previewBox.innerHTML = sketchifyMermaidSvg(res.svg, seedFromId(code));
    } catch (err) {
      peleOk = false;
      previewBox.appendChild(
        h("div", { className: "error-text" }, err instanceof Error ? err.message : "Invalid Mermaid"),
      );
    }

    const shapesResult = parseMermaidToShapes(code);
    shapesBtn.disabled = !shapesResult.ok;
    blockBtn.disabled = !peleOk;
    if (editingEl && shapesResult.ok) {
      hintBox.textContent =
        shapesResult.kind === "sequence"
          ? "Sequence diagram detected: convert this block into editable boxes, lifelines & arrows, or save changes as a live Pele block."
          : "Flowchart detected: convert this block into editable shapes, or save changes as a live Pele block.";
    } else if (editingEl) {
      hintBox.textContent =
        "Editing existing Mermaid block (rendered synchronously by Pele). Non-flowchart/sequence diagrams stay as live Pele blocks.";
    } else if (shapesResult.ok) {
      hintBox.textContent =
        shapesResult.kind === "sequence"
          ? "Sequence diagram detected: convert into editable boxes, lifelines & arrows, or insert as a live Pele block."
          : "Flowchart detected: convert into editable shapes or insert as a live Pele block.";
    } else {
      hintBox.textContent =
        "Non-flowchart/sequence diagram: insert as a live Pele block (ER, gantt, state, etc.).";
    }
  }

  textarea.addEventListener("input", updatePreview);
  updatePreview();

  blockBtn.addEventListener("click", () => {
    const cur = store.state;
    if (!peleOk || !cur.board) return;
    if (editingEl) {
      store.commitOps([
        {
          op: "patch",
          id: editingEl.id,
          changes: { code, width: renderedSize.width, height: renderedSize.height },
        },
      ]);
    } else {
      const cam = cur.camera;
      const centerX = (window.innerWidth / 2 - cam.x) / cam.zoom - renderedSize.width / 2;
      const centerY = (window.innerHeight / 2 - cam.y) / cam.zoom - renderedSize.height / 2;
      const el = createElement({
        type: "mermaid",
        x: Math.round(centerX),
        y: Math.round(centerY),
        width: renderedSize.width,
        height: renderedSize.height,
        code,
      });
      store.commitOps([{ op: "upsert", elements: [el] }]);
      store.setState({ selectedIds: new Set([el.id]) });
    }
    store.setState({ modal: null, editingMermaidId: null });
  });

  shapesBtn.addEventListener("click", () => {
    convertMermaidToShapes(store, code, editingEl);
  });

  const modal = h(
    "div",
    { className: "modal", role: "dialog", "aria-label": "Mermaid diagram" },
    h(
      "div",
      { className: "modal-head" },
      h("h3", null, editingEl ? "Edit Mermaid Block" : "Import Mermaid Diagram"),
      h(
        "button",
        {
          className: "btn btn-icon",
          "aria-label": "Close",
          onClick: () => store.setState({ modal: null, editingMermaidId: null }),
        },
        icons.close(),
      ),
    ),
    h(
      "div",
      { className: "modal-body" },
      h(
        "div",
        { style: "display:flex;gap:6px;flex-wrap:wrap;" },
        ...(["flowchart", "sequence", "er"] as const).map((preset) =>
          h(
            "button",
            {
              className: "btn",
              onClick: () => {
                textarea.value = MERMAID_PRESETS[preset];
                updatePreview();
              },
            },
            preset === "flowchart" ? "Flowchart" : preset === "sequence" ? "Sequence" : "ER Diagram",
          ),
        ),
      ),
      h("div", { className: "mermaid-split" }, textarea, previewBox),
      hintBox,
    ),
    h("div", { className: "modal-foot" }, shapesBtn, blockBtn),
  );

  return wrapBackdrop(store, modal);
}

function renderAgentModal(store: Store): HTMLElement {
  const origin = window.location.origin;
  const boardId = store.state.board?.id ?? "<boardId>";
  const mcpUrl = `${origin}/mcp`;

  const mcpConfig = JSON.stringify(
    {
      mcpServers: {
        zdraw: {
          url: mcpUrl,
          headers: {
            Authorization: "Bearer YOUR_ZDRAW_TOKEN",
          },
        },
      },
    },
    null,
    2,
  );

  const curlSnippet = `curl -X POST "${mcpUrl}" \\
  -H "Authorization: Bearer YOUR_ZDRAW_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"layout_diagram","arguments":{"boardId":"${boardId}","nodes":[{"id":"a","label":"User"},{"id":"b","label":"Worker"}],"edges":[{"from":"a","to":"b"}]}}}'`;

  const copyText = (text: string, label: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      store.showToast(`Copied ${label}`);
    });
  };

  const modal = h(
    "div",
    { className: "modal", role: "dialog", "aria-label": "Connect AI Agent" },
    h(
      "div",
      { className: "modal-head" },
      h("h3", null, "Connect an AI Agent (Remote MCP)"),
      h(
        "button",
        {
          className: "btn btn-icon",
          "aria-label": "Close",
          onClick: () => store.setState({ modal: null }),
        },
        icons.close(),
      ),
    ),
    h(
      "div",
      { className: "modal-body" },
      h(
        "div",
        { className: "muted-text" },
        "Plug any MCP-compatible coding agent into this board using Streamable HTTP. Changes pushed by agents appear live on screen.",
      ),
      h(
        "div",
        { className: "row-between" },
        h("strong", { style: "font-size:12.5px;" }, `Endpoint: ${mcpUrl}`),
        h(
          "button",
          { className: "btn", onClick: () => copyText(mcpUrl, "MCP URL") },
          icons.copy(),
          "Copy URL",
        ),
      ),
      h(
        "div",
        { className: "row-between" },
        h("strong", { style: "font-size:12.5px;" }, `Current Board ID: ${boardId}`),
        h(
          "button",
          { className: "btn", onClick: () => copyText(boardId, "Board ID") },
          icons.copy(),
          "Copy ID",
        ),
      ),
      h("pre", { className: "code-box", style: "margin:0;overflow-x:auto;" }, mcpConfig),
      h(
        "div",
        { className: "row-between" },
        h("span", { className: "muted-text" }, "Quick curl test"),
        h(
          "button",
          { className: "btn", onClick: () => copyText(curlSnippet, "curl command") },
          icons.copy(),
          "Copy curl",
        ),
      ),
      h("pre", { className: "code-box", style: "margin:0;overflow-x:auto;" }, curlSnippet),
    ),
    h(
      "div",
      { className: "modal-foot" },
      h(
        "button",
        { className: "btn btn-primary", onClick: () => store.setState({ modal: null }) },
        "Done",
      ),
    ),
  );

  return wrapBackdrop(store, modal);
}

function renderShareModal(store: Store): HTMLElement {
  const board = store.state.board;
  if (!board) return h("div");

  const shareUrl = board.shareToken ? `${window.location.origin}/s/${board.shareToken}` : null;

  const toggleShare = async (enabled: boolean) => {
    try {
      const res = await api.setShareLink(board.id, enabled);
      store.setState({ board: res.board });
      await store.refreshBoards();
      store.showToast(enabled ? "Share link enabled" : "Share link disabled");
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : "Failed to update share link");
    }
  };

  const modal = h(
    "div",
    { className: "modal modal-sm", role: "dialog", "aria-label": "Share board" },
    h(
      "div",
      { className: "modal-head" },
      h("h3", null, "Share Board (Read-Only)"),
      h(
        "button",
        {
          className: "btn btn-icon",
          "aria-label": "Close",
          onClick: () => store.setState({ modal: null }),
        },
        icons.close(),
      ),
    ),
    h(
      "div",
      { className: "modal-body" },
      h(
        "div",
        { className: "muted-text" },
        "Anyone with a share link can view and pan/zoom this board live in real time, without editing or accessing other boards.",
      ),
      shareUrl
        ? h(
            "div",
            { style: "display:flex;flex-direction:column;gap:8px;" },
            h("input", {
              className: "field-input",
              type: "text",
              readonly: true,
              value: shareUrl,
            }),
            h(
              "div",
              { style: "display:flex;gap:8px;flex-wrap:wrap;" },
              h(
                "button",
                {
                  className: "btn btn-primary",
                  onClick: () => {
                    void navigator.clipboard.writeText(shareUrl);
                    store.showToast("Share link copied");
                  },
                },
                icons.copy(),
                "Copy link",
              ),
              h(
                "button",
                { className: "btn", onClick: () => void toggleShare(true) },
                "Rotate link",
              ),
              h(
                "button",
                { className: "btn btn-danger", onClick: () => void toggleShare(false) },
                "Revoke",
              ),
            ),
          )
        : h(
            "button",
            { className: "btn btn-primary", onClick: () => void toggleShare(true) },
            icons.share(),
            "Create read-only share link",
          ),
    ),
  );

  return wrapBackdrop(store, modal);
}
