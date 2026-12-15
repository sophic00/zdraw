import { render as renderPele } from "pele";
import rough from "roughjs";
import {
  buildElementMap,
  getArrowPathPoints,
  getElementBounds,
  getSelectionHandles,
  type RectBounds,
} from "../../shared/geometry";
import {
  seedFromId,
  type ArrowElement,
  type BackgroundStyle,
  type CanvasElement,
  type FontFamily,
  type Point,
} from "../../shared/schema";
import {
  getAdaptiveRadius,
  getArrowHeadWings,
  getArrowLabelAnchor,
  getRoughShapeOptions,
  roundedDiamondSvgPath,
  roundedPolylineSvgPath,
  roundedRectSvgPath,
} from "../../shared/sketch";
import {
  getCanvasBg,
  getFrameDefaultFill,
  getGridDotColor,
  getGridLineColor,
  resolveFill,
  resolveLabelColor,
  resolveStroke,
  type ThemeMode,
} from "../../shared/theme";
import type { Camera } from "../state";
import { sketchifyMermaidSvg } from "./rough-svg";

export interface RenderOverlayState {
  camera: Camera;
  selectedIds: ReadonlySet<string>;
  marquee: RectBounds | null;
  snapTargetId: string | null;
  theme: "light" | "dark";
  background: BackgroundStyle;
}

const HAND_FONT_STACK = '"Excalifont", "Virgil", "Segoe Print", "Bradley Hand", cursive, sans-serif';

function canvasFont(size: number, family: FontFamily, bold = false): string {
  const weight = bold ? "600 " : "";
  if (family === "mono") return `${weight}${size}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  if (family === "hand") return `${weight}${size}px ${HAND_FONT_STACK}`;
  return `${weight}${size}px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
}

function drawCenteredText(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  fontSize: number,
  fontFamily: FontFamily,
  color: string,
  align: "left" | "center" | "right" = "center",
): void {
  const lines = text.split("\n");
  const lineHeight = fontSize * 1.35;
  const totalHeight = lines.length * lineHeight;
  let y = cy - totalHeight / 2 + lineHeight / 2;

  ctx.save();
  ctx.font = canvasFont(fontSize, fontFamily);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  for (const line of lines) {
    ctx.fillText(line, cx, y);
    y += lineHeight;
  }
  ctx.restore();
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  rc: ReturnType<typeof rough.canvas>,
  from: Point,
  to: Point,
  color: string,
  strokeWidth: number,
  roughness: number,
  seed: number,
): void {
  const [w1, w2] = getArrowHeadWings(from, to, strokeWidth);
  if (roughness > 0.05) {
    const headOpts = {
      seed,
      roughness: Math.min(1.1, roughness * 0.7),
      bowing: 0.8,
      stroke: color,
      strokeWidth,
      disableMultiStroke: true,
    };
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    rc.line(to[0], to[1], w1[0], w1[1], headOpts);
    rc.line(to[0], to[1], w2[0], w2[1], headOpts);
    ctx.restore();
    return;
  }
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(w1[0], w1[1]);
  ctx.lineTo(to[0], to[1]);
  ctx.lineTo(w2[0], w2[1]);
  ctx.stroke();
  ctx.restore();
}

function drawBackground(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  camera: Camera,
  background: BackgroundStyle,
  theme: ThemeMode,
): void {
  ctx.fillStyle = getCanvasBg(theme);
  ctx.fillRect(0, 0, width, height);

  if (background === "none") return;

  const baseStep = 24;
  let step = baseStep * camera.zoom;
  while (step < 14) step *= 2;
  while (step > 56) step /= 2;

  const offsetX = ((camera.x % step) + step) % step;
  const offsetY = ((camera.y % step) + step) % step;

  if (background === "dots") {
    ctx.fillStyle = getGridDotColor(theme);
    for (let x = offsetX; x < width; x += step) {
      for (let y = offsetY; y < height; y += step) {
        ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
      }
    }
    return;
  }

  ctx.strokeStyle = getGridLineColor(theme);
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = offsetX; x < width; x += step) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  for (let y = offsetY; y < height; y += step) {
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();
}

export class CanvasRenderer {
  private readonly mermaidCache = new Map<
    string,
    { svg: string; width: number; height: number } | { error: string }
  >();

  renderMermaidSvg(code: string): { svg: string; width: number; height: number } | { error: string } {
    const cached = this.mermaidCache.get(code);
    if (cached) return cached;
    try {
      const res = renderPele(code);
      const val = {
        svg: sketchifyMermaidSvg(res.svg, seedFromId(code)),
        width: res.width,
        height: res.height,
      };
      this.mermaidCache.set(code, val);
      return val;
    } catch (err) {
      const val = { error: err instanceof Error ? err.message : "Invalid Mermaid diagram" };
      this.mermaidCache.set(code, val);
      return val;
    }
  }

  render(
    canvas: HTMLCanvasElement,
    mermaidLayer: HTMLElement,
    elements: readonly CanvasElement[],
    overlay: RenderOverlayState,
  ): void {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    drawBackground(ctx, rect.width, rect.height, overlay.camera, overlay.background, overlay.theme);

    ctx.save();
    ctx.translate(overlay.camera.x, overlay.camera.y);
    ctx.scale(overlay.camera.zoom, overlay.camera.zoom);

    const rc = rough.canvas(canvas);
    const elementMap = buildElementMap(elements);
    const bgPaper = getCanvasBg(overlay.theme);

    for (const el of elements) {
      this.drawElement(ctx, rc, el, elementMap, overlay.theme, bgPaper);
    }

    // Snap ring when hovering target shape with arrow tool
    if (overlay.snapTargetId) {
      const target = elementMap.get(overlay.snapTargetId);
      if (target) {
        ctx.save();
        ctx.strokeStyle = "#2563EB";
        ctx.lineWidth = 2 / overlay.camera.zoom;
        ctx.setLineDash([5 / overlay.camera.zoom, 4 / overlay.camera.zoom]);
        ctx.strokeRect(target.x - 6, target.y - 6, target.width + 12, target.height + 12);
        ctx.restore();
      }
    }

    this.drawSelection(ctx, elements, elementMap, overlay);

    if (overlay.marquee) {
      ctx.save();
      ctx.fillStyle = "rgba(37, 99, 235, 0.08)";
      ctx.strokeStyle = "#2563EB";
      ctx.lineWidth = 1.25 / overlay.camera.zoom;
      ctx.fillRect(overlay.marquee.x, overlay.marquee.y, overlay.marquee.width, overlay.marquee.height);
      ctx.strokeRect(overlay.marquee.x, overlay.marquee.y, overlay.marquee.width, overlay.marquee.height);
      ctx.restore();
    }

    ctx.restore();
    ctx.restore();

    this.syncMermaidLayer(mermaidLayer, elements, overlay.camera);
  }

  private drawElement(
    ctx: CanvasRenderingContext2D,
    rc: ReturnType<typeof rough.canvas>,
    el: CanvasElement,
    elementMap: ReadonlyMap<string, CanvasElement>,
    theme: ThemeMode,
    bgPaper: string,
  ): void {
    const stroke = resolveStroke(el.stroke, theme);
    const fillStyle = el.fillStyle;
    const resolvedFill = resolveFill(el.fill, fillStyle, theme);
    const hasFill = resolvedFill !== "transparent";

    ctx.save();
    ctx.globalAlpha = el.opacity;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    if (el.type === "frame") {
      const useDefaultFill =
        !hasFill || (theme === "dark" && el.fill === "rgba(37, 99, 235, 0.04)");
      const frameFill = useDefaultFill ? getFrameDefaultFill(theme) : resolvedFill;
      if (el.roughness > 0.05) {
        rc.path(roundedRectSvgPath(el.x, el.y, el.width, el.height, 14), {
          seed: el.seed,
          roughness: Math.min(1.1, el.roughness),
          bowing: 1,
          stroke,
          strokeWidth: 1.5,
          strokeLineDash: [8, 6],
          disableMultiStroke: true,
          fill: frameFill,
          fillStyle: "solid",
        });
      } else {
        ctx.fillStyle = frameFill;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([7, 5]);
        drawRoundedRectPath(ctx, el.x, el.y, el.width, el.height, 12);
        ctx.fill();
        ctx.stroke();
      }
      if (el.label) {
        ctx.setLineDash([]);
        ctx.font = canvasFont(14, el.fontFamily);
        ctx.fillStyle = stroke;
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(el.label, el.x + 12, el.y + 10);
      }
      ctx.restore();
      return;
    }

    if (el.type === "rectangle") {
      const r = getAdaptiveRadius(el.width, el.height, el.rounded);
      if (el.roughness <= 0.05) {
        ctx.fillStyle = resolvedFill;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = el.strokeWidth;
        drawRoundedRectPath(ctx, el.x, el.y, el.width, el.height, r);
        if (hasFill) ctx.fill();
        ctx.stroke();
      } else {
        rc.path(
          roundedRectSvgPath(el.x, el.y, el.width, el.height, r),
          getRoughShapeOptions(el, stroke, resolvedFill, hasFill),
        );
      }
      if (el.label) {
        drawCenteredText(
          ctx,
          el.label,
          el.x + el.width / 2,
          el.y + el.height / 2,
          el.fontSize,
          el.fontFamily,
          resolveLabelColor(el.stroke, el.fill, fillStyle, theme),
        );
      }
      ctx.restore();
      return;
    }

    if (el.type === "ellipse") {
      const cx = el.x + el.width / 2;
      const cy = el.y + el.height / 2;
      if (el.roughness <= 0.05) {
        ctx.beginPath();
        ctx.ellipse(cx, cy, el.width / 2, el.height / 2, 0, 0, Math.PI * 2);
        ctx.fillStyle = resolvedFill;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = el.strokeWidth;
        if (hasFill) ctx.fill();
        ctx.stroke();
      } else {
        rc.ellipse(cx, cy, el.width, el.height, getRoughShapeOptions(el, stroke, resolvedFill, hasFill));
      }
      if (el.label) {
        drawCenteredText(
          ctx,
          el.label,
          cx,
          cy,
          el.fontSize,
          el.fontFamily,
          resolveLabelColor(el.stroke, el.fill, fillStyle, theme),
        );
      }
      ctx.restore();
      return;
    }

    if (el.type === "diamond") {
      const cx = el.x + el.width / 2;
      const cy = el.y + el.height / 2;
      const diamondPath = roundedDiamondSvgPath(el.x, el.y, el.width, el.height);
      if (el.roughness <= 0.05) {
        const p2d = new Path2D(diamondPath);
        ctx.fillStyle = resolvedFill;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = el.strokeWidth;
        ctx.lineJoin = "round";
        if (hasFill) ctx.fill(p2d);
        ctx.stroke(p2d);
      } else {
        rc.path(diamondPath, getRoughShapeOptions(el, stroke, resolvedFill, hasFill));
      }
      if (el.label) {
        drawCenteredText(
          ctx,
          el.label,
          cx,
          cy,
          el.fontSize,
          el.fontFamily,
          resolveLabelColor(el.stroke, el.fill, fillStyle, theme),
        );
      }
      ctx.restore();
      return;
    }

    if (el.type === "text") {
      const align = el.align;
      const tx =
        align === "center"
          ? el.x + el.width / 2
          : align === "right"
            ? el.x + el.width
            : el.x;
      drawCenteredText(
        ctx,
        el.text,
        tx,
        el.y + el.height / 2,
        el.fontSize,
        el.fontFamily,
        stroke,
        align,
      );
      ctx.restore();
      return;
    }

    if (el.type === "freedraw") {
      if (el.points.length === 1) {
        const p = el.points[0]!;
        ctx.fillStyle = stroke;
        ctx.beginPath();
        ctx.arc(el.x + p[0], el.y + p[1], el.strokeWidth / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = el.strokeWidth;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        const first = el.points[0]!;
        ctx.moveTo(el.x + first[0], el.y + first[1]);
        for (let i = 1; i < el.points.length; i++) {
          const prev = el.points[i - 1]!;
          const curr = el.points[i]!;
          const midX = el.x + (prev[0] + curr[0]) / 2;
          const midY = el.y + (prev[1] + curr[1]) / 2;
          ctx.quadraticCurveTo(el.x + prev[0], el.y + prev[1], midX, midY);
        }
        const last = el.points[el.points.length - 1]!;
        ctx.lineTo(el.x + last[0], el.y + last[1]);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (el.type === "arrow") {
      this.drawArrow(ctx, rc, el, elementMap, stroke, bgPaper);
      ctx.restore();
      return;
    }

    // Mermaid SVGs render in mermaidLayer
    ctx.restore();
  }

  private drawArrow(
    ctx: CanvasRenderingContext2D,
    rc: ReturnType<typeof rough.canvas>,
    el: ArrowElement,
    elementMap: ReadonlyMap<string, CanvasElement>,
    stroke: string,
    bgPaper: string,
  ): void {
    const { points, controlPoint } = getArrowPathPoints(el, elementMap);
    if (points.length < 2) return;

    ctx.save();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = el.strokeWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (el.roughness <= 0.05) {
      if (el.dashed) {
        ctx.setLineDash([7, 5]);
      }
      ctx.beginPath();
      if (controlPoint) {
        const start = points[0]!;
        const end = points[points.length - 1]!;
        ctx.moveTo(start[0], start[1]);
        ctx.quadraticCurveTo(controlPoint[0], controlPoint[1], end[0], end[1]);
      } else if (points.length > 2) {
        const p2d = new Path2D(roundedPolylineSvgPath(points, 14));
        ctx.stroke(p2d);
      } else {
        ctx.moveTo(points[0]![0], points[0]![1]);
        ctx.lineTo(points[1]![0], points[1]![1]);
      }
      if (controlPoint || points.length <= 2) {
        ctx.stroke();
      }
      ctx.setLineDash([]);
    } else {
      const start = points[0]!;
      const end = points[points.length - 1]!;
      const pathD = controlPoint
        ? `M ${start[0].toFixed(2)} ${start[1].toFixed(2)} Q ${controlPoint[0].toFixed(2)} ${controlPoint[1].toFixed(2)} ${end[0].toFixed(2)} ${end[1].toFixed(2)}`
        : points.length > 2
          ? roundedPolylineSvgPath(points, 14)
          : `M ${start[0].toFixed(2)} ${start[1].toFixed(2)} L ${end[0].toFixed(2)} ${end[1].toFixed(2)}`;
      rc.path(pathD, {
        seed: el.seed,
        roughness: el.roughness * 0.85,
        bowing: 1.15,
        stroke,
        strokeWidth: el.strokeWidth,
        strokeLineDash: el.dashed ? [8, 7] : undefined,
        disableMultiStroke: el.dashed,
      });
    }

    if (el.endArrow === "arrow") {
      const from = controlPoint ?? points[points.length - 2]!;
      const to = points[points.length - 1]!;
      drawArrowHead(ctx, rc, from, to, stroke, el.strokeWidth, el.roughness, el.seed + 11);
    }
    if (el.startArrow === "arrow") {
      const from = controlPoint ?? points[1]!;
      const to = points[0]!;
      drawArrowHead(ctx, rc, from, to, stroke, el.strokeWidth, el.roughness, el.seed + 23);
    }

    if (el.label) {
      const [lx, ly] = getArrowLabelAnchor(points, controlPoint);

      ctx.font = canvasFont(13, el.fontFamily);
      const lines = el.label.split("\n");
      let maxLineW = 0;
      for (const line of lines) {
        const w = ctx.measureText(line).width;
        if (w > maxLineW) maxLineW = w;
      }
      const lineHeight = 13 * 1.35;
      const bw = Math.max(36, maxLineW + 14);
      const bh = Math.max(22, lines.length * lineHeight + 6);
      ctx.fillStyle = bgPaper;
      drawRoundedRectPath(ctx, lx - bw / 2, ly - bh / 2, bw, bh, 6);
      ctx.fill();
      drawCenteredText(ctx, el.label, lx, ly, 13, el.fontFamily, stroke);
    }
    ctx.restore();
  }

  private drawSelection(
    ctx: CanvasRenderingContext2D,
    elements: readonly CanvasElement[],
    elementMap: ReadonlyMap<string, CanvasElement>,
    overlay: RenderOverlayState,
  ): void {
    if (overlay.selectedIds.size === 0) return;

    const selected = elements.filter((e) => overlay.selectedIds.has(e.id));
    if (selected.length === 0) return;

    const invZoom = 1 / overlay.camera.zoom;

    if (selected.length === 1 && selected[0]!.type === "arrow") {
      const arrow = selected[0]!;
      const { points } = getArrowPathPoints(arrow, elementMap);
      const start = points[0]!;
      const end = points[points.length - 1]!;
      ctx.save();
      for (const pt of [start, end]) {
        ctx.fillStyle = "#FFFFFF";
        ctx.strokeStyle = "#2563EB";
        ctx.lineWidth = 2 * invZoom;
        ctx.beginPath();
        ctx.arc(pt[0], pt[1], 5.5 * invZoom, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const el of selected) {
      const b = getElementBounds(el, elementMap);
      if (b.x < minX) minX = b.x;
      if (b.y < minY) minY = b.y;
      if (b.x + b.width > maxX) maxX = b.x + b.width;
      if (b.y + b.height > maxY) maxY = b.y + b.height;
    }

    const pad = 6 * invZoom;
    const box: RectBounds = {
      x: minX - pad,
      y: minY - pad,
      width: maxX - minX + pad * 2,
      height: maxY - minY + pad * 2,
    };

    ctx.save();
    ctx.strokeStyle = "#2563EB";
    ctx.lineWidth = 1.5 * invZoom;
    ctx.strokeRect(box.x, box.y, box.width, box.height);

    if (selected.length === 1) {
      const hs = 8 * invZoom;
      for (const h of getSelectionHandles(box)) {
        ctx.fillStyle = "#FFFFFF";
        ctx.strokeStyle = "#2563EB";
        ctx.lineWidth = 1.5 * invZoom;
        ctx.fillRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
        ctx.strokeRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
      }
    }
    ctx.restore();
  }

  private syncMermaidLayer(
    layer: HTMLElement,
    elements: readonly CanvasElement[],
    camera: Camera,
  ): void {
    layer.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`;

    const mermaidEls = elements.filter((e) => e.type === "mermaid");
    const existingCards = new Map<string, HTMLElement>();
    for (const child of Array.from(layer.children)) {
      if (child instanceof HTMLElement && child.dataset.elId) {
        existingCards.set(child.dataset.elId, child);
      }
    }

    const activeIds = new Set(mermaidEls.map((e) => e.id));
    for (const [id, node] of existingCards.entries()) {
      if (!activeIds.has(id)) {
        node.remove();
      }
    }

    for (const el of mermaidEls) {
      let card = existingCards.get(el.id);
      if (!card) {
        card = document.createElement("div");
        card.className = "mermaid-card";
        card.dataset.elId = el.id;
        layer.appendChild(card);
      }
      card.style.left = `${el.x}px`;
      card.style.top = `${el.y}px`;
      card.style.width = `${el.width}px`;
      card.style.height = `${el.height}px`;
      card.style.opacity = String(el.opacity);

      if (card.dataset.code !== el.code) {
        card.dataset.code = el.code;
        const rendered = this.renderMermaidSvg(el.code);
        if ("svg" in rendered) {
          card.innerHTML = rendered.svg;
        } else {
          card.innerHTML = `<div class="mermaid-card-error">${escapeHtml(rendered.error)}</div>`;
        }
      }
    }
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
