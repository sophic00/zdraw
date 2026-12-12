import { getSceneBounds } from "../../shared/geometry";
import { dedupeElementIds, parseMermaidToShapes } from "../../shared/mermaid";
import { createElement, type MermaidElement } from "../../shared/schema";
import type { CanvasRenderer } from "../canvas/renderer";
import type { Store } from "../state";

export function convertMermaidToShapes(
  store: Store,
  code: string,
  editingEl?: MermaidElement,
): void {
  const st = store.state;
  const origin = editingEl
    ? { x: Math.round(editingEl.x), y: Math.round(editingEl.y) }
    : {
        x: Math.round((window.innerWidth / 2 - st.camera.x) / st.camera.zoom - 240),
        y: Math.round((window.innerHeight / 2 - st.camera.y) / st.camera.zoom - 120),
      };

  const parsed = parseMermaidToShapes(code, {
    origin,
    style: st.defaults.roughness > 0.1 ? "sketch" : "crisp",
  });
  if (!parsed.ok) return;

  const existingIds = new Set(
    (st.board?.elements ?? [])
      .filter((el) => el.id !== editingEl?.id)
      .map((el) => el.id),
  );
  const converted = dedupeElementIds(parsed.elements, existingIds);

  store.commitOps(
    editingEl
      ? [
          { op: "delete", ids: [editingEl.id] },
          { op: "upsert", elements: converted },
        ]
      : [{ op: "upsert", elements: converted }],
  );

  store.setState({
    selectedIds: new Set(converted.map((el) => el.id)),
    modal: null,
    editingMermaidId: null,
  });
  store.showToast("Converted to editable shapes", true);
}

/**
 * Pastes detected Mermaid code onto the board centered at `center`,
 * converting flowcharts/sequence diagrams into editable shapes or
 * falling back to a live Pele Mermaid block.
 */
export function pasteMermaidToBoard(
  store: Store,
  renderer: Pick<CanvasRenderer, "renderMermaidSvg">,
  code: string,
  center: { x: number; y: number },
): void {
  const st = store.state;
  if (!st.board) return;
  const wasEmpty = st.board.elements.length === 0;

  const parsed = parseMermaidToShapes(code, {
    style: st.defaults.roughness > 0.1 ? "sketch" : "crisp",
  });

  if (parsed.ok) {
    const existingIds = new Set(st.board.elements.map((el) => el.id));
    const remapped = dedupeElementIds(parsed.elements, existingIds);

    const bounds = getSceneBounds(remapped);
    const dx = bounds ? Math.round(center.x - (bounds.x + bounds.width / 2)) : 0;
    const dy = bounds ? Math.round(center.y - (bounds.y + bounds.height / 2)) : 0;
    const shifted = remapped.map((el) => ({
      ...el,
      x: el.x + dx,
      y: el.y + dy,
    }));

    store.commitOps([{ op: "upsert", elements: shifted }], true);
    store.setState({ selectedIds: new Set(shifted.map((el) => el.id)) });
    store.showToast(
      parsed.kind === "sequence" ? "Pasted Mermaid sequence diagram" : "Pasted Mermaid flowchart",
      true,
    );
    if (wasEmpty) {
      store.fitToContent();
    }
    return;
  }

  const rendered = renderer.renderMermaidSvg(code);
  if ("error" in rendered) {
    store.showToast(`Mermaid syntax error: ${rendered.error}`);
    return;
  }

  const width = Math.max(240, Math.ceil(rendered.width) + 24);
  const height = Math.max(160, Math.ceil(rendered.height) + 24);
  const el = createElement({
    type: "mermaid",
    x: Math.round(center.x - width / 2),
    y: Math.round(center.y - height / 2),
    width,
    height,
    code,
  });

  store.commitOps([{ op: "upsert", elements: [el] }], true);
  store.setState({ selectedIds: new Set([el.id]) });
  store.showToast("Pasted Mermaid diagram", true);
  if (wasEmpty) {
    store.fitToContent();
  }
}
