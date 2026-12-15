import {
  boundsIntersect,
  buildElementMap,
  distancePointToSegment,
  getArrowPathPoints,
  getElementBounds,
  type HandleId,
  hitTestElement,
  hitTestSelectionHandles,
  type RectBounds,
} from "../../shared/geometry";
import { extractMermaidFromClipboard } from "../../shared/mermaid";
import { duplicateElements } from "../../shared/ops";
import {
  type CanvasElement,
  createElement,
  estimateTextDimensions,
  fitTextBox,
  type Point,
} from "../../shared/schema";
import type { Store, ToolId } from "../state";
import { pasteMermaidToBoard } from "../ui/mermaid-actions";
import type { CanvasRenderer } from "./renderer";

type DragSession =
  | { kind: "pan"; startScreen: Point; startCam: { x: number; y: number } }
  | { kind: "marquee"; startWorld: Point }
  | {
      kind: "move";
      startWorld: Point;
      initialPositions: Map<string, { x: number; y: number }>;
      moved: boolean;
      beforeElements: CanvasElement[];
    }
  | {
      kind: "resize";
      id: string;
      handle: HandleId;
      startWorld: Point;
      initialBounds: RectBounds;
      initialFontSize?: number;
      initialFreedrawPoints?: Point[];
      moved: boolean;
      beforeElements: CanvasElement[];
    }
  | {
      kind: "arrow-handle";
      id: string;
      end: "start" | "end";
      moved: boolean;
      beforeElements: CanvasElement[];
    }
  | {
      kind: "create-shape";
      tool: "rectangle" | "ellipse" | "diamond" | "frame";
      id: string;
      startWorld: Point;
      beforeElements: CanvasElement[];
    }
  | {
      kind: "create-arrow";
      id: string;
      startWorld: Point;
      beforeElements: CanvasElement[];
    }
  | {
      kind: "create-freedraw";
      id: string;
      origin: Point;
      points: Point[];
      beforeElements: CanvasElement[];
    };

function simplifyPolyline(points: Point[], tolerance = 1.6): Point[] {
  if (points.length <= 2) return points;
  let maxDist = 0;
  let index = 0;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  for (let i = 1; i < points.length - 1; i++) {
    const d = distancePointToSegment(points[i]![0], points[i]![1], first, last);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > tolerance) {
    const left = simplifyPolyline(points.slice(0, index + 1), tolerance);
    const right = simplifyPolyline(points.slice(index), tolerance);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

export class CanvasController {
  private drag: DragSession | null = null;
  private marquee: RectBounds | null = null;
  private snapTargetId: string | null = null;
  private spacePressed = false;
  private activeEditor: HTMLTextAreaElement | null = null;
  private rafPending = false;
  private cleanupFns: Array<() => void> = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly mermaidLayer: HTMLElement,
    private readonly renderer: CanvasRenderer,
    private readonly store: Store,
  ) {
    this.bindEvents();
    this.cleanupFns.push(this.store.subscribe(() => this.scheduleRender()));
    if (document.fonts) {
      void document.fonts.load('16px "Excalifont"').then(() => this.scheduleRender());
      void document.fonts.ready.then(() => this.scheduleRender());
      const onFontLoaded = () => this.scheduleRender();
      document.fonts.addEventListener("loadingdone", onFontLoaded);
      this.cleanupFns.push(() => {
        document.fonts.removeEventListener("loadingdone", onFontLoaded);
      });
    }
    this.scheduleRender();
  }

  destroy(): void {
    this.closeInlineEditor(true);
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns = [];
  }

  scheduleRender(): void {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      const st = this.store.state;
      const elements = st.board?.elements ?? [];
      this.renderer.render(this.canvas, this.mermaidLayer, elements, {
        camera: st.camera,
        selectedIds: st.selectedIds,
        marquee: this.marquee,
        snapTargetId: this.snapTargetId,
        theme: st.theme,
        background: st.board?.background ?? "dots",
      });
    });
  }

  private screenToWorld(clientX: number, clientY: number): Point {
    const rect = this.canvas.getBoundingClientRect();
    const { camera } = this.store.state;
    return [
      (clientX - rect.left - camera.x) / camera.zoom,
      (clientY - rect.top - camera.y) / camera.zoom,
    ];
  }

  private findTopElementAt(wx: number, wy: number): CanvasElement | null {
    const elements = this.store.state.board?.elements ?? [];
    const map = buildElementMap(elements);
    const tol = 8 / Math.max(0.25, this.store.state.camera.zoom);
    for (let i = elements.length - 1; i >= 0; i--) {
      const el = elements[i]!;
      if (hitTestElement(wx, wy, el, map, tol)) {
        return el;
      }
    }
    return null;
  }

  private findSnapShapeAt(wx: number, wy: number, excludeId?: string): CanvasElement | null {
    const elements = this.store.state.board?.elements ?? [];
    const map = buildElementMap(elements);
    for (let i = elements.length - 1; i >= 0; i--) {
      const el = elements[i]!;
      if (el.id === excludeId) continue;
      if (el.type === "arrow" || el.type === "freedraw" || el.type === "frame") continue;
      if (hitTestElement(wx, wy, el, map, 10)) {
        return el;
      }
    }
    return null;
  }

  private hitTestSelectedHandle(
    wx: number,
    wy: number,
    sel: CanvasElement,
    map: ReadonlyMap<string, CanvasElement>,
    zoom: number,
  ): HandleId | null {
    const arrowPts =
      sel.type === "arrow"
        ? (() => {
            const { points } = getArrowPathPoints(sel, map);
            return { start: points[0]!, end: points[points.length - 1]! };
          })()
        : undefined;
    return hitTestSelectionHandles(wx, wy, getElementBounds(sel, map), zoom, arrowPts);
  }

  private updateCursor(wx: number, wy: number): void {
    const st = this.store.state;
    if (st.mode !== "owner" || st.tool === "pan" || this.spacePressed) {
      this.canvas.style.cursor = this.drag?.kind === "pan" ? "grabbing" : "grab";
      return;
    }
    if (st.tool !== "select") {
      this.canvas.style.cursor = st.tool === "text" ? "text" : "crosshair";
      return;
    }
    if (st.selectedIds.size === 1) {
      const id = Array.from(st.selectedIds)[0]!;
      const elements = st.board?.elements ?? [];
      const map = buildElementMap(elements);
      const sel = map.get(id);
      if (sel) {
        const handle = this.hitTestSelectedHandle(wx, wy, sel, map, st.camera.zoom);
        if (handle) {
          this.canvas.style.cursor =
            handle === "nw" || handle === "se"
              ? "nwse-resize"
              : handle === "ne" || handle === "sw"
                ? "nesw-resize"
                : handle === "n" || handle === "s"
                  ? "ns-resize"
                  : handle === "e" || handle === "w"
                    ? "ew-resize"
                    : "pointer";
          return;
        }
      }
    }
    const hit = this.findTopElementAt(wx, wy);
    this.canvas.style.cursor = hit ? "move" : "default";
  }

  private bindEvents(): void {
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.button !== 1) return;
      this.closeInlineEditor(true);
      this.canvas.setPointerCapture(e.pointerId);

      const st = this.store.state;
      const beforeElements = st.board?.elements ?? [];
      const world = this.screenToWorld(e.clientX, e.clientY);

      if (e.button === 1 || this.spacePressed || st.tool === "pan" || st.mode !== "owner") {
        this.drag = {
          kind: "pan",
          startScreen: [e.clientX, e.clientY],
          startCam: { x: st.camera.x, y: st.camera.y },
        };
        this.canvas.style.cursor = "grabbing";
        return;
      }

      if (st.tool === "select") {
        const elements = st.board?.elements ?? [];
        const map = buildElementMap(elements);

        if (st.selectedIds.size === 1) {
          const selId = Array.from(st.selectedIds)[0]!;
          const sel = map.get(selId);
          if (sel) {
            const handle = this.hitTestSelectedHandle(world[0], world[1], sel, map, st.camera.zoom);
            if (handle === "arrow-start" || handle === "arrow-end") {
              this.drag = {
                kind: "arrow-handle",
                id: sel.id,
                end: handle === "arrow-start" ? "start" : "end",
                moved: false,
                beforeElements,
              };
              return;
            }
            if (handle) {
              const initialBounds =
                sel.type === "freedraw"
                  ? getElementBounds(sel, map)
                  : { x: sel.x, y: sel.y, width: sel.width, height: sel.height };
              const initialFreedrawPoints =
                sel.type === "freedraw"
                  ? sel.points.map(
                      ([px, py]) =>
                        [sel.x + px - initialBounds.x, sel.y + py - initialBounds.y] as Point,
                    )
                  : undefined;
              this.drag = {
                kind: "resize",
                id: sel.id,
                handle,
                startWorld: world,
                initialBounds,
                initialFontSize: sel.type === "text" ? sel.fontSize : undefined,
                initialFreedrawPoints,
                moved: false,
                beforeElements,
              };
              return;
            }
          }
        }

        const hit = this.findTopElementAt(world[0], world[1]);
        if (hit) {
          let nextSelected = new Set(st.selectedIds);
          if (e.shiftKey) {
            if (nextSelected.has(hit.id)) nextSelected.delete(hit.id);
            else nextSelected.add(hit.id);
          } else if (!nextSelected.has(hit.id)) {
            nextSelected = new Set([hit.id]);
          }
          this.store.setState({ selectedIds: nextSelected });

          const initialPositions = new Map<string, { x: number; y: number }>();
          for (const id of nextSelected) {
            const el = map.get(id);
            if (el) {
              initialPositions.set(id, { x: el.x, y: el.y });
            }
          }
          this.drag = {
            kind: "move",
            startWorld: world,
            initialPositions,
            moved: false,
            beforeElements,
          };
          return;
        }

        if (!e.shiftKey) {
          this.store.setState({ selectedIds: new Set() });
        }
        this.drag = { kind: "marquee", startWorld: world };
        return;
      }

      if (st.tool === "text") {
        e.preventDefault();
        const el = createElement({
          type: "text",
          x: Math.round(world[0]),
          y: Math.round(world[1] - 12),
          text: "",
          stroke: st.defaults.stroke,
          fontFamily: st.defaults.fontFamily,
          width: 160,
          height: 28,
        });
        this.store.commitOps([{ op: "upsert", elements: [el] }]);
        this.store.setState({ selectedIds: new Set([el.id]), tool: "select" });
        this.openInlineEditor(el);
        return;
      }

      if (st.tool === "arrow") {
        const snap = this.findSnapShapeAt(world[0], world[1]);
        const el = createElement({
          type: "arrow",
          x: world[0],
          y: world[1],
          points: [
            [0, 0],
            [1, 1],
          ],
          startId: snap?.id,
          stroke: st.defaults.stroke,
          strokeWidth: st.defaults.strokeWidth,
          roughness: st.defaults.roughness,
          fontFamily: st.defaults.fontFamily,
        });
        this.store.applyLocalOps([{ op: "upsert", elements: [el] }]);
        this.store.setState({ selectedIds: new Set([el.id]) });
        this.drag = {
          kind: "create-arrow",
          id: el.id,
          startWorld: world,
          beforeElements,
        };
        return;
      }

      if (st.tool === "freedraw") {
        const el = createElement({
          type: "freedraw",
          x: world[0],
          y: world[1],
          points: [[0, 0]],
          stroke: st.defaults.stroke,
          strokeWidth: st.defaults.strokeWidth,
          roughness: st.defaults.roughness,
        });
        this.store.applyLocalOps([{ op: "upsert", elements: [el] }]);
        this.drag = {
          kind: "create-freedraw",
          id: el.id,
          origin: world,
          points: [[0, 0]],
          beforeElements,
        };
        return;
      }

      const shapeTool = st.tool;
      const el = createElement({
        type: shapeTool,
        x: Math.round(world[0]),
        y: Math.round(world[1]),
        width: 4,
        height: 4,
        stroke: shapeTool === "frame" ? "#94A3B8" : st.defaults.stroke,
        fill: shapeTool === "frame" ? "rgba(37, 99, 235, 0.04)" : st.defaults.fill,
        fillStyle: shapeTool === "frame" ? "solid" : st.defaults.fillStyle,
        strokeWidth: st.defaults.strokeWidth,
        roughness: shapeTool === "frame" ? (st.defaults.roughness > 0.1 ? 1.0 : 0) : st.defaults.roughness,
        fontFamily: st.defaults.fontFamily,
        label: shapeTool === "frame" ? "Frame" : undefined,
      });
      this.store.applyLocalOps([{ op: "upsert", elements: [el] }]);
      this.store.setState({ selectedIds: new Set([el.id]) });
      this.drag = {
        kind: "create-shape",
        tool: shapeTool,
        id: el.id,
        startWorld: world,
        beforeElements,
      };
    };

    const onPointerMove = (e: PointerEvent) => {
      const world = this.screenToWorld(e.clientX, e.clientY);

      if (!this.drag) {
        if (this.store.state.tool === "arrow" && this.store.state.mode === "owner") {
          const snap = this.findSnapShapeAt(world[0], world[1]);
          if (this.snapTargetId !== (snap?.id ?? null)) {
            this.snapTargetId = snap?.id ?? null;
            this.scheduleRender();
          }
        } else if (this.snapTargetId !== null) {
          this.snapTargetId = null;
          this.scheduleRender();
        }
        this.updateCursor(world[0], world[1]);
        return;
      }

      const d = this.drag;
      if (d.kind === "pan") {
        this.store.setState({
          camera: {
            ...this.store.state.camera,
            x: d.startCam.x + (e.clientX - d.startScreen[0]),
            y: d.startCam.y + (e.clientY - d.startScreen[1]),
          },
        });
        return;
      }

      if (d.kind === "marquee") {
        const x = Math.min(d.startWorld[0], world[0]);
        const y = Math.min(d.startWorld[1], world[1]);
        const width = Math.abs(world[0] - d.startWorld[0]);
        const height = Math.abs(world[1] - d.startWorld[1]);
        this.marquee = { x, y, width, height };
        const elements = this.store.state.board?.elements ?? [];
        const map = buildElementMap(elements);
        const hits = new Set<string>();
        for (const el of elements) {
          if (boundsIntersect(this.marquee, getElementBounds(el, map))) {
            hits.add(el.id);
          }
        }
        this.store.setState({ selectedIds: hits });
        this.scheduleRender();
        return;
      }

      if (d.kind === "move") {
        const dx = world[0] - d.startWorld[0];
        const dy = world[1] - d.startWorld[1];
        if (Math.hypot(dx, dy) > 1.5) d.moved = true;
        if (!d.moved) return;
        const ops = Array.from(d.initialPositions.entries()).map(([id, init]) => ({
          op: "patch" as const,
          id,
          changes: { x: Math.round(init.x + dx), y: Math.round(init.y + dy) },
        }));
        this.store.applyLocalOps(ops);
        return;
      }

      if (d.kind === "resize") {
        const b = d.initialBounds;
        let x = b.x;
        let y = b.y;
        let w = b.width;
        let h = b.height;
        const dx = world[0] - d.startWorld[0];
        const dy = world[1] - d.startWorld[1];
        d.moved = true;

        if (d.handle.includes("e")) w = Math.max(24, b.width + dx);
        if (d.handle.includes("s")) h = Math.max(24, b.height + dy);
        if (d.handle.includes("w")) {
          const nw = Math.max(24, b.width - dx);
          x = b.x + (b.width - nw);
          w = nw;
        }
        if (d.handle.includes("n")) {
          const nh = Math.max(24, b.height - dy);
          y = b.y + (b.height - nh);
          h = nh;
        }
        const target = this.store.state.board?.elements.find((el) => el.id === d.id);
        if (target?.type === "text" && d.initialFontSize !== undefined) {
          const hasH = d.handle.includes("e") || d.handle.includes("w");
          const hasV = d.handle.includes("n") || d.handle.includes("s");
          const sx = w / Math.max(1, b.width);
          const sy = h / Math.max(1, b.height);
          const scale = hasH && hasV ? Math.max(sx, sy) : hasH ? sx : sy;
          const fit = fitTextBox(target.text, d.initialFontSize * scale, target.fontFamily);
          const nx = d.handle.includes("w") ? b.x + b.width - fit.width : b.x;
          const ny = d.handle.includes("n") ? b.y + b.height - fit.height : b.y;
          this.store.applyLocalOps([
            { op: "patch", id: d.id, changes: { x: Math.round(nx), y: Math.round(ny), ...fit } },
          ]);
          return;
        }
        if (target?.type === "freedraw" && d.initialFreedrawPoints) {
          const sx = w / Math.max(1, b.width);
          const sy = h / Math.max(1, b.height);
          const scaledPoints: Point[] = d.initialFreedrawPoints.map(([px, py]) => [
            Number((px * sx).toFixed(2)),
            Number((py * sy).toFixed(2)),
          ]);
          this.store.applyLocalOps([
            {
              op: "patch",
              id: d.id,
              changes: {
                x: Math.round(x),
                y: Math.round(y),
                width: Math.round(w),
                height: Math.round(h),
                points: scaledPoints,
              },
            },
          ]);
          return;
        }
        this.store.applyLocalOps([
          { op: "patch", id: d.id, changes: { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) } },
        ]);
        return;
      }

      if (d.kind === "arrow-handle") {
        const elements = this.store.state.board?.elements ?? [];
        const arrow = elements.find((el) => el.id === d.id);
        if (!arrow || arrow.type !== "arrow") return;
        const snap = this.findSnapShapeAt(world[0], world[1], arrow.id);
        this.snapTargetId = snap?.id ?? null;
        d.moved = true;

        if (d.end === "start") {
          const endWorld: Point = [
            arrow.x + arrow.points[arrow.points.length - 1]![0],
            arrow.y + arrow.points[arrow.points.length - 1]![1],
          ];
          this.store.applyLocalOps([
            {
              op: "patch",
              id: arrow.id,
              changes: {
                x: world[0],
                y: world[1],
                points: [
                  [0, 0],
                  [endWorld[0] - world[0], endWorld[1] - world[1]],
                ],
                startId: snap?.id,
              },
            },
          ]);
        } else {
          this.store.applyLocalOps([
            {
              op: "patch",
              id: arrow.id,
              changes: {
                points: [
                  [0, 0],
                  [world[0] - arrow.x, world[1] - arrow.y],
                ],
                endId: snap?.id,
              },
            },
          ]);
        }
        return;
      }

      if (d.kind === "create-shape") {
        const x = Math.min(d.startWorld[0], world[0]);
        const y = Math.min(d.startWorld[1], world[1]);
        const width = Math.max(4, Math.abs(world[0] - d.startWorld[0]));
        const height = Math.max(4, Math.abs(world[1] - d.startWorld[1]));
        this.store.applyLocalOps([
          {
            op: "patch",
            id: d.id,
            changes: {
              x: Math.round(x),
              y: Math.round(y),
              width: Math.round(width),
              height: Math.round(height),
            },
          },
        ]);
        return;
      }

      if (d.kind === "create-arrow") {
        const snap = this.findSnapShapeAt(world[0], world[1], d.id);
        this.snapTargetId = snap?.id ?? null;
        this.store.applyLocalOps([
          {
            op: "patch",
            id: d.id,
            changes: {
              points: [
                [0, 0],
                [world[0] - d.startWorld[0], world[1] - d.startWorld[1]],
              ],
              endId: snap?.id,
            },
          },
        ]);
        return;
      }

      if (d.kind === "create-freedraw") {
        const rx = world[0] - d.origin[0];
        const ry = world[1] - d.origin[1];
        const prev = d.points[d.points.length - 1]!;
        if (Math.hypot(rx - prev[0], ry - prev[1]) < 2.5) return;
        d.points.push([rx, ry]);
        this.store.applyLocalOps([
          { op: "patch", id: d.id, changes: { points: [...d.points] } },
        ]);
      }
    };

    const onPointerUp = () => {
      if (!this.drag) return;
      const d = this.drag;
      this.drag = null;
      this.marquee = null;
      this.snapTargetId = null;

      if (d.kind === "create-shape") {
        const el = this.store.state.board?.elements.find((x) => x.id === d.id);
        if (el && el.width < 12 && el.height < 12) {
          // Click-to-drop default size
          const w = d.tool === "frame" ? 360 : 160;
          const h = d.tool === "frame" ? 240 : d.tool === "diamond" ? 96 : 68;
          this.store.commitOps(
            [{ op: "upsert", elements: [{ ...el, width: w, height: h }] }],
            true,
            d.beforeElements,
          );
        } else if (el) {
          this.store.commitOps([{ op: "upsert", elements: [el] }], true, d.beforeElements);
        }
        this.store.setState({ tool: "select" });
      } else if (d.kind === "create-arrow") {
        const el = this.store.state.board?.elements.find((x) => x.id === d.id);
        if (el?.type === "arrow") {
          const end = el.points[el.points.length - 1]!;
          if (Math.hypot(end[0], end[1]) < 8 && !el.endId) {
            this.store.applyLocalOps([{ op: "delete", ids: [el.id] }]);
            this.store.setState({ selectedIds: new Set() });
          } else {
            this.store.commitOps([{ op: "upsert", elements: [el] }], true, d.beforeElements);
          }
        }
        this.store.setState({ tool: "select" });
      } else if (d.kind === "create-freedraw") {
        const simplified = simplifyPolyline(d.points, 1.5);
        const el = this.store.state.board?.elements.find((x) => x.id === d.id);
        if (el?.type === "freedraw") {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const [px, py] of simplified) {
            if (px < minX) minX = px;
            if (py < minY) minY = py;
            if (px > maxX) maxX = px;
            if (py > maxY) maxY = py;
          }
          const normalizedPoints: Point[] = simplified.map(([px, py]) => [
            Number((px - minX).toFixed(2)),
            Number((py - minY).toFixed(2)),
          ]);
          this.store.commitOps(
            [
              {
                op: "upsert",
                elements: [
                  {
                    ...el,
                    x: Math.round(d.origin[0] + minX),
                    y: Math.round(d.origin[1] + minY),
                    width: Math.max(1, Math.round(maxX - minX)),
                    height: Math.max(1, Math.round(maxY - minY)),
                    points: normalizedPoints,
                  },
                ],
              },
            ],
            true,
            d.beforeElements,
          );
        }
      } else if (d.kind === "move" && d.moved) {
        const movedEls = (this.store.state.board?.elements ?? []).filter((e) =>
          d.initialPositions.has(e.id),
        );
        if (movedEls.length > 0) {
          this.store.commitOps([{ op: "upsert", elements: movedEls }], true, d.beforeElements);
        }
      } else if ((d.kind === "resize" || d.kind === "arrow-handle") && d.moved) {
        const el = this.store.state.board?.elements.find((x) => x.id === d.id);
        if (el) {
          this.store.commitOps([{ op: "upsert", elements: [el] }], true, d.beforeElements);
        }
      }

      this.scheduleRender();
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.004);
        this.store.zoomAt(factor, e.clientX - rect.left, e.clientY - rect.top);
      } else {
        const cam = this.store.state.camera;
        this.store.setState({
          camera: {
            ...cam,
            x: cam.x - e.deltaX,
            y: cam.y - e.deltaY,
          },
        });
      }
    };

    const onDblClick = (e: MouseEvent) => {
      if (this.store.state.mode !== "owner") return;
      const world = this.screenToWorld(e.clientX, e.clientY);
      const hit = this.findTopElementAt(world[0], world[1]);
      if (!hit) return;
      if (hit.type === "mermaid") {
        this.store.setState({ modal: "mermaid", editingMermaidId: hit.id });
        return;
      }
      if (hit.type === "freedraw") return;
      this.openInlineEditor(hit);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (
        mod &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "k" &&
        this.store.state.mode === "owner"
      ) {
        e.preventDefault();
        if (this.store.state.modal === "boards") {
          this.store.setState({ modal: null });
        } else {
          this.store.setState({ modal: "boards", editingMermaidId: null });
          void this.store.refreshBoards();
        }
        return;
      }

      if (e.key === "Escape" && this.store.state.modal !== null) {
        this.store.setState({ modal: null, editingMermaidId: null });
        return;
      }

      if (
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement ||
        this.store.state.modal !== null
      ) {
        return;
      }

      if (e.code === "Space") {
        this.spacePressed = true;
        this.canvas.style.cursor = "grab";
        return;
      }

      const st = this.store.state;

      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) this.store.redo();
        else this.store.undo();
        return;
      }

      if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        const ids = new Set((st.board?.elements ?? []).map((el) => el.id));
        this.store.setState({ selectedIds: ids });
        return;
      }

      if (mod && e.key.toLowerCase() === "d" && st.mode === "owner") {
        e.preventDefault();
        this.duplicateSelected();
        return;
      }

      if ((e.key === "Delete" || e.key === "Backspace") && st.selectedIds.size > 0 && st.mode === "owner") {
        e.preventDefault();
        this.store.commitOps([{ op: "delete", ids: Array.from(st.selectedIds) }]);
        this.store.setState({ selectedIds: new Set() });
        return;
      }

      if (e.key === "Escape") {
        this.store.setState({ selectedIds: new Set(), tool: "select" });
        return;
      }

      if (e.key === "=" || e.key === "+") {
        this.store.zoomAt(1.15);
        return;
      }
      if (e.key === "-") {
        this.store.zoomAt(1 / 1.15);
        return;
      }
      if (e.key === "0") {
        this.store.fitToContent();
        return;
      }

      if (st.mode !== "owner") return;
      const toolMap: Record<string, ToolId> = {
        "1": "select",
        v: "select",
        "2": "pan",
        h: "pan",
        "3": "rectangle",
        r: "rectangle",
        "4": "ellipse",
        o: "ellipse",
        "5": "diamond",
        d: "diamond",
        "6": "arrow",
        a: "arrow",
        "7": "freedraw",
        p: "freedraw",
        "8": "text",
        t: "text",
        "9": "frame",
        f: "frame",
      };
      const nextTool = toolMap[e.key.toLowerCase()];
      if (nextTool) {
        this.store.setState({ tool: nextTool });
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        this.spacePressed = false;
        this.canvas.style.cursor = "default";
      }
    };

    const onResize = () => this.scheduleRender();

    const onPaste = (e: ClipboardEvent) => {
      const st = this.store.state;
      if (st.mode !== "owner" || !st.board || st.modal !== null) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      ) {
        return;
      }

      const raw = e.clipboardData?.getData("text/plain") ?? "";
      const code = extractMermaidFromClipboard(raw);
      if (!code) return;

      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const viewCenterX = (rect.width / 2 - st.camera.x) / st.camera.zoom;
      const viewCenterY = (rect.height / 2 - st.camera.y) / st.camera.zoom;
      pasteMermaidToBoard(this.store, this.renderer, code, {
        x: viewCenterX,
        y: viewCenterY,
      });
    };

    this.canvas.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    this.canvas.addEventListener("wheel", onWheel, { passive: false });
    this.canvas.addEventListener("dblclick", onDblClick);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("resize", onResize);
    window.addEventListener("paste", onPaste);

    this.cleanupFns.push(() => {
      this.canvas.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      this.canvas.removeEventListener("wheel", onWheel);
      this.canvas.removeEventListener("dblclick", onDblClick);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("paste", onPaste);
    });
  }

  duplicateSelected(): void {
    const st = this.store.state;
    if (!st.board || st.selectedIds.size === 0) return;
    const clones = duplicateElements(st.board.elements, st.selectedIds, 24);
    if (clones.length === 0) return;
    this.store.commitOps([{ op: "upsert", elements: clones }]);
    this.store.setState({ selectedIds: new Set(clones.map((c) => c.id)) });
  }

  private openInlineEditor(el: CanvasElement): void {
    this.closeInlineEditor(true);
    const { camera } = this.store.state;
    const rect = this.canvas.getBoundingClientRect();
    const bounds = getElementBounds(el, buildElementMap(this.store.state.board?.elements ?? []));

    const ta = document.createElement("textarea");
    ta.className = "inline-editor";
    ta.value = el.type === "text" ? el.text : (el.label ?? "");

    const screenX = rect.left + camera.x + bounds.x * camera.zoom;
    const screenY = rect.top + camera.y + bounds.y * camera.zoom;
    const w = Math.max(140, bounds.width * camera.zoom);
    const h = Math.max(44, bounds.height * camera.zoom);

    ta.style.left = `${Math.max(12, Math.min(window.innerWidth - w - 12, screenX))}px`;
    ta.style.top = `${Math.max(58, Math.min(window.innerHeight - h - 12, screenY))}px`;
    ta.style.width = `${w}px`;
    ta.style.minHeight = `${h}px`;
    ta.style.fontSize = `${Math.max(13, Math.round(el.fontSize * camera.zoom))}px`;
    ta.style.fontFamily =
      el.fontFamily === "mono"
        ? "var(--font-mono)"
        : el.fontFamily === "hand"
          ? "var(--font-hand)"
          : "var(--font-sans)";
    ta.style.textAlign = el.type === "text" ? el.align : "center";
    ta.dataset.elId = el.id;

    ta.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape") {
        evt.preventDefault();
        this.closeInlineEditor(false);
      } else if (evt.key === "Enter" && (evt.metaKey || evt.ctrlKey)) {
        evt.preventDefault();
        this.closeInlineEditor(true);
      }
    });
    ta.addEventListener("blur", () => {
      this.closeInlineEditor(true);
    });

    document.body.appendChild(ta);
    this.activeEditor = ta;
    ta.focus();
    ta.select();
  }

  private closeInlineEditor(commit: boolean): void {
    const ta = this.activeEditor;
    if (!ta) return;
    this.activeEditor = null;
    const elId = ta.dataset.elId;
    const val = ta.value;
    ta.remove();

    if (!commit || !elId) return;
    const el = this.store.state.board?.elements.find((e) => e.id === elId);
    if (!el) return;

    if (el.type === "text") {
      if (!val.trim()) {
        this.store.commitOps([{ op: "delete", ids: [el.id] }]);
        this.store.setState({ selectedIds: new Set() });
      } else {
        const dims = estimateTextDimensions(val, el.fontSize, el.fontFamily);
        this.store.commitOps([
          { op: "patch", id: el.id, changes: { text: val, width: dims.width, height: dims.height } },
        ]);
      }
    } else {
      this.store.commitOps([
        { op: "patch", id: el.id, changes: { label: val.trim() ? val : undefined } },
      ]);
    }
  }
}
