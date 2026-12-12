import type { ArrowElement, CanvasElement, Point } from "./schema";

export interface RectBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type HandleId =
  | "nw"
  | "n"
  | "ne"
  | "e"
  | "se"
  | "s"
  | "sw"
  | "w"
  | "arrow-start"
  | "arrow-end";

export function buildElementMap(elements: readonly CanvasElement[]): Map<string, CanvasElement> {
  const map = new Map<string, CanvasElement>();
  for (const el of elements) {
    map.set(el.id, el);
  }
  return map;
}

export function getShapeCenter(el: CanvasElement): Point {
  return [el.x + el.width / 2, el.y + el.height / 2];
}

/**
 * Computes the point on a shape's boundary along the ray from its center
 * toward `(towardX, towardY)`, padded outward by `gap` pixels.
 */
export function intersectShapeBoundary(
  el: CanvasElement,
  towardX: number,
  towardY: number,
  gap = 4,
): Point {
  const [cx, cy] = getShapeCenter(el);
  const dx = towardX - cx;
  const dy = towardY - cy;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) {
    return [cx, cy];
  }
  const ux = dx / len;
  const uy = dy / len;
  const hw = Math.max(1, el.width / 2);
  const hh = Math.max(1, el.height / 2);

  let dist = 0;
  if (el.type === "ellipse") {
    // Ray (cx + t*ux, cy + t*uy) intersecting ellipse (x/hw)^2 + (y/hh)^2 = 1
    const denom = Math.hypot(ux / hw, uy / hh);
    dist = denom > 1e-6 ? 1 / denom : hw;
  } else if (el.type === "diamond") {
    // Ray intersecting |x|/hw + |y|/hh = 1
    const denom = Math.abs(ux) / hw + Math.abs(uy) / hh;
    dist = denom > 1e-6 ? 1 / denom : hw;
  } else {
    // Axis-aligned rectangle/frame/text/mermaid
    const tx = Math.abs(ux) > 1e-6 ? hw / Math.abs(ux) : Infinity;
    const ty = Math.abs(uy) > 1e-6 ? hh / Math.abs(uy) : Infinity;
    dist = Math.min(tx, ty);
  }

  return [cx + ux * (dist + gap), cy + uy * (dist + gap)];
}

export function resolveArrowEndpoints(
  arrow: ArrowElement,
  elementMap: ReadonlyMap<string, CanvasElement>,
): { start: Point; end: Point } {
  const firstRel = arrow.points[0] ?? [0, 0];
  const lastRel = arrow.points[arrow.points.length - 1] ?? [100, 0];
  let start: Point = [arrow.x + firstRel[0], arrow.y + firstRel[1]];
  let end: Point = [arrow.x + lastRel[0], arrow.y + lastRel[1]];

  const startTarget = arrow.startId ? elementMap.get(arrow.startId) : undefined;
  const endTarget = arrow.endId ? elementMap.get(arrow.endId) : undefined;

  if (startTarget && endTarget && startTarget.id === endTarget.id) {
    return {
      start: [startTarget.x + startTarget.width, startTarget.y + startTarget.height * 0.35],
      end: [startTarget.x + startTarget.width * 0.65, startTarget.y],
    };
  }

  if (startTarget && endTarget) {
    const [ecx, ecy] = getShapeCenter(endTarget);
    const [scx, scy] = getShapeCenter(startTarget);
    start = intersectShapeBoundary(startTarget, ecx, ecy, 4);
    end = intersectShapeBoundary(endTarget, scx, scy, 5);
  } else if (startTarget) {
    start = intersectShapeBoundary(startTarget, end[0], end[1], 4);
  } else if (endTarget) {
    end = intersectShapeBoundary(endTarget, start[0], start[1], 5);
  }

  return { start, end };
}

export function getCurvedControlPoint(start: Point, end: Point): Point {
  const mx = (start[0] + end[0]) / 2;
  const my = (start[1] + end[1]) / 2;
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const len = Math.hypot(dx, dy);
  if (len < 1) return [mx, my];
  const offset = Math.min(48, Math.max(16, len * 0.16));
  // Perpendicular normal
  const nx = -dy / len;
  const ny = dx / len;
  return [mx + nx * offset, my + ny * offset];
}

/**
 * Returns world-space polyline points for rendering/hit-testing/SVG export.
 * For `curved` arrows, samples the quadratic Bezier curve cleanly.
 */
export function getArrowPathPoints(
  arrow: ArrowElement,
  elementMap: ReadonlyMap<string, CanvasElement>,
): { points: Point[]; controlPoint?: Point } {
  const { start, end } = resolveArrowEndpoints(arrow, elementMap);

  if (arrow.points.length > 2 && !arrow.startId && !arrow.endId) {
    return {
      points: arrow.points.map(([px, py]) => [arrow.x + px, arrow.y + py]),
    };
  }

  if (arrow.routing === "orthogonal") {
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    if (Math.abs(dx) >= Math.abs(dy)) {
      const midX = start[0] + dx / 2;
      return {
        points: [start, [midX, start[1]], [midX, end[1]], end],
      };
    }
    const midY = start[1] + dy / 2;
    return {
      points: [start, [start[0], midY], [end[0], midY], end],
    };
  }

  if (arrow.routing === "curved") {
    const ctrl = getCurvedControlPoint(start, end);
    const sampled: Point[] = [];
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const mt = 1 - t;
      const x = mt * mt * start[0] + 2 * mt * t * ctrl[0] + t * t * end[0];
      const y = mt * mt * start[1] + 2 * mt * t * ctrl[1] + t * t * end[1];
      sampled.push([x, y]);
    }
    return { points: sampled, controlPoint: ctrl };
  }

  return { points: [start, end] };
}

export function getElementBounds(
  el: CanvasElement,
  elementMap?: ReadonlyMap<string, CanvasElement>,
): RectBounds {
  if (el.type === "arrow") {
    const map = elementMap ?? new Map<string, CanvasElement>();
    const { points } = getArrowPathPoints(el, map);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of points) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    return {
      x: minX,
      y: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };
  }

  if (el.type === "freedraw") {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of el.points) {
      const wx = el.x + px;
      const wy = el.y + py;
      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
    }
    if (!Number.isFinite(minX)) {
      return { x: el.x, y: el.y, width: el.width, height: el.height };
    }
    return {
      x: minX,
      y: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };
  }

  return { x: el.x, y: el.y, width: el.width, height: el.height };
}

export function getSceneBounds(elements: readonly CanvasElement[]): RectBounds | null {
  if (elements.length === 0) return null;
  const map = buildElementMap(elements);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of elements) {
    const b = getElementBounds(el, map);
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

export function distancePointToSegment(px: number, py: number, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    return Math.hypot(px - a[0], py - a[1]);
  }
  const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / lenSq));
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}

export function hitTestElement(
  x: number,
  y: number,
  el: CanvasElement,
  elementMap: ReadonlyMap<string, CanvasElement>,
  tolerance = 8,
): boolean {
  if (el.type === "arrow") {
    const { points } = getArrowPathPoints(el, elementMap);
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i]!;
      const b = points[i + 1]!;
      if (distancePointToSegment(x, y, a, b) <= tolerance) {
        return true;
      }
    }
    return false;
  }

  if (el.type === "freedraw") {
    if (el.points.length === 1) {
      const p = el.points[0]!;
      return Math.hypot(x - (el.x + p[0]), y - (el.y + p[1])) <= tolerance;
    }
    for (let i = 0; i < el.points.length - 1; i++) {
      const a = el.points[i]!;
      const b = el.points[i + 1]!;
      if (
        distancePointToSegment(x, y, [el.x + a[0], el.y + a[1]], [el.x + b[0], el.y + b[1]]) <=
        tolerance
      ) {
        return true;
      }
    }
    return false;
  }

  if (el.type === "frame") {
    // Hit frame on its header tab or border edge so clicking inside selects shapes within
    const inHeader = x >= el.x && x <= el.x + Math.min(220, el.width) && y >= el.y - 26 && y <= el.y + 24;
    if (inHeader) return true;
    const nearLeft = Math.abs(x - el.x) <= tolerance && y >= el.y && y <= el.y + el.height;
    const nearRight = Math.abs(x - (el.x + el.width)) <= tolerance && y >= el.y && y <= el.y + el.height;
    const nearTop = Math.abs(y - el.y) <= tolerance && x >= el.x && x <= el.x + el.width;
    const nearBottom = Math.abs(y - (el.y + el.height)) <= tolerance && x >= el.x && x <= el.x + el.width;
    return nearLeft || nearRight || nearTop || nearBottom;
  }

  if (el.type === "ellipse") {
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    const rx = Math.max(4, el.width / 2) + tolerance;
    const ry = Math.max(4, el.height / 2) + tolerance;
    const norm = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
    return norm <= 1;
  }

  if (el.type === "diamond") {
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    const rx = Math.max(4, el.width / 2) + tolerance;
    const ry = Math.max(4, el.height / 2) + tolerance;
    return Math.abs(x - cx) / rx + Math.abs(y - cy) / ry <= 1;
  }

  // rectangle, text, mermaid
  return (
    x >= el.x - tolerance &&
    x <= el.x + el.width + tolerance &&
    y >= el.y - tolerance &&
    y <= el.y + el.height + tolerance
  );
}

export function getSelectionHandles(bounds: RectBounds): Array<{ id: HandleId; x: number; y: number }> {
  const { x, y, width, height } = bounds;
  const mx = x + width / 2;
  const my = y + height / 2;
  return [
    { id: "nw", x, y },
    { id: "n", x: mx, y },
    { id: "ne", x: x + width, y },
    { id: "e", x: x + width, y: my },
    { id: "se", x: x + width, y: y + height },
    { id: "s", x: mx, y: y + height },
    { id: "sw", x, y: y + height },
    { id: "w", x, y: my },
  ];
}

export function hitTestSelectionHandles(
  x: number,
  y: number,
  bounds: RectBounds,
  zoom: number,
  arrowEndpoints?: { start: Point; end: Point },
): HandleId | null {
  const radius = 9 / Math.max(0.25, zoom);
  if (arrowEndpoints) {
    if (Math.hypot(x - arrowEndpoints.start[0], y - arrowEndpoints.start[1]) <= radius) {
      return "arrow-start";
    }
    if (Math.hypot(x - arrowEndpoints.end[0], y - arrowEndpoints.end[1]) <= radius) {
      return "arrow-end";
    }
    return null;
  }

  for (const h of getSelectionHandles(bounds)) {
    if (Math.abs(x - h.x) <= radius && Math.abs(y - h.y) <= radius) {
      return h.id;
    }
  }
  return null;
}

export function boundsIntersect(a: RectBounds, b: RectBounds): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}
