import type { Drawable, Options } from "roughjs/bin/core";
import type { RoughGenerator } from "roughjs/bin/generator";
import type { CanvasElement, Point } from "./schema";

/**
 * Adaptive corner radius matching Excalidraw's soft roundness on rectangles.
 */
export function getAdaptiveRadius(width: number, height: number, rounded = true): number {
  if (!rounded) return 0;
  return Math.min(Math.min(width, height) * 0.25, 28);
}

/**
 * Generates an SVG path string for a rectangle with quadratic Bezier rounded corners.
 */
export function roundedRectSvgPath(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): string {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  if (radius <= 0.5) {
    return `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z`;
  }
  return [
    `M ${x + radius} ${y}`,
    `L ${x + w - radius} ${y}`,
    `Q ${x + w} ${y} ${x + w} ${y + radius}`,
    `L ${x + w} ${y + h - radius}`,
    `Q ${x + w} ${y + h} ${x + w - radius} ${y + h}`,
    `L ${x + radius} ${y + h}`,
    `Q ${x} ${y + h} ${x} ${y + h - radius}`,
    `L ${x} ${y + radius}`,
    `Q ${x} ${y} ${x + radius} ${y}`,
    "Z",
  ].join(" ");
}

/**
 * Rounds each vertex of a closed polygon with quadratic Bezier arcs.
 */
export function roundedPolygonSvgPath(
  points: readonly Point[],
  cornerRatio = 0.16,
): string {
  if (points.length < 3) return "";
  const segs: string[] = [];
  const n = points.length;

  for (let i = 0; i < n; i++) {
    const prev = points[(i - 1 + n) % n]!;
    const curr = points[i]!;
    const next = points[(i + 1) % n]!;

    const dPrev = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
    const dNext = Math.hypot(next[0] - curr[0], next[1] - curr[1]);

    const offIn = Math.min(dPrev * cornerRatio, 18);
    const offOut = Math.min(dNext * cornerRatio, 18);

    const inPt: Point =
      dPrev > 0.001
        ? [
            curr[0] - ((curr[0] - prev[0]) / dPrev) * offIn,
            curr[1] - ((curr[1] - prev[1]) / dPrev) * offIn,
          ]
        : curr;
    const outPt: Point =
      dNext > 0.001
        ? [
            curr[0] + ((next[0] - curr[0]) / dNext) * offOut,
            curr[1] + ((next[1] - curr[1]) / dNext) * offOut,
          ]
        : curr;

    if (i === 0) {
      segs.push(`M ${inPt[0].toFixed(2)} ${inPt[1].toFixed(2)}`);
    } else {
      segs.push(`L ${inPt[0].toFixed(2)} ${inPt[1].toFixed(2)}`);
    }
    segs.push(`Q ${curr[0].toFixed(2)} ${curr[1].toFixed(2)} ${outPt[0].toFixed(2)} ${outPt[1].toFixed(2)}`);
  }

  segs.push("Z");
  return segs.join(" ");
}

/**
 * Softly rounded diamond SVG path matching Excalidraw's diamond tips.
 */
export function roundedDiamondSvgPath(
  x: number,
  y: number,
  w: number,
  h: number,
): string {
  const cx = x + w / 2;
  const cy = y + h / 2;
  return roundedPolygonSvgPath([
    [cx, y],
    [x + w, cy],
    [cx, y + h],
    [x, cy],
  ]);
}

/**
 * Builds a smooth rounded-elbow path for multi-point orthogonal arrows.
 */
export function roundedPolylineSvgPath(
  points: readonly Point[],
  cornerRadius = 14,
): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0]![0].toFixed(2)} ${points[0]![1].toFixed(2)}`;
  if (points.length === 2) {
    return `M ${points[0]![0].toFixed(2)} ${points[0]![1].toFixed(2)} L ${points[1]![0].toFixed(2)} ${points[1]![1].toFixed(2)}`;
  }

  const segs: string[] = [`M ${points[0]![0].toFixed(2)} ${points[0]![1].toFixed(2)}`];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const next = points[i + 1]!;

    const dIn = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
    const dOut = Math.hypot(next[0] - curr[0], next[1] - curr[1]);
    const r = Math.min(cornerRadius, dIn * 0.45, dOut * 0.45);

    if (r <= 0.5 || dIn < 0.001 || dOut < 0.001) {
      segs.push(`L ${curr[0].toFixed(2)} ${curr[1].toFixed(2)}`);
      continue;
    }

    const inX = curr[0] - ((curr[0] - prev[0]) / dIn) * r;
    const inY = curr[1] - ((curr[1] - prev[1]) / dIn) * r;
    const outX = curr[0] + ((next[0] - curr[0]) / dOut) * r;
    const outY = curr[1] + ((next[1] - curr[1]) / dOut) * r;

    segs.push(`L ${inX.toFixed(2)} ${inY.toFixed(2)}`);
    segs.push(`Q ${curr[0].toFixed(2)} ${curr[1].toFixed(2)} ${outX.toFixed(2)} ${outY.toFixed(2)}`);
  }

  const last = points[points.length - 1]!;
  segs.push(`L ${last[0].toFixed(2)} ${last[1].toFixed(2)}`);
  return segs.join(" ");
}

/**
 * RoughJS options tuned to Excalidraw's hand-drawn aesthetic.
 */
export function getRoughShapeOptions(
  el: Pick<CanvasElement, "seed" | "roughness" | "strokeWidth" | "fillStyle">,
  stroke: string,
  fill: string,
  hasFill: boolean,
): Options {
  return {
    seed: el.seed,
    roughness: el.roughness,
    bowing: 1.2,
    stroke,
    strokeWidth: el.strokeWidth,
    fill: hasFill ? fill : undefined,
    fillStyle: el.fillStyle ?? "hachure",
    fillWeight: Math.max(0.85, el.strokeWidth * 0.55),
    hachureGap: Math.max(4.5, el.strokeWidth * 3.8),
    hachureAngle: -41,
    curveFitting: 0.95,
    curveStepCount: 9,
    disableMultiStroke: false,
  };
}

/**
 * Shared arrowhead wing coordinates for canvas and SVG rendering.
 */
export function getArrowHeadWings(
  from: Point,
  to: Point,
  strokeWidth: number,
): [Point, Point] {
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const len = 13 + strokeWidth * 1.4;
  const spread = Math.PI / 6.2;
  return [
    [to[0] - len * Math.cos(angle - spread), to[1] - len * Math.sin(angle - spread)],
    [to[0] - len * Math.cos(angle + spread), to[1] - len * Math.sin(angle + spread)],
  ];
}

/**
 * Returns the visual midpoint for placing a label along an arrow path.
 */
export function getArrowLabelAnchor(points: readonly Point[], controlPoint?: Point): Point {
  const start = points[0]!;
  const end = points[points.length - 1]!;
  if (controlPoint) {
    return [
      0.25 * start[0] + 0.5 * controlPoint[0] + 0.25 * end[0],
      0.25 * start[1] + 0.5 * controlPoint[1] + 0.25 * end[1],
    ];
  }
  if (points.length % 2 === 1) {
    return points[Math.floor(points.length / 2)]!;
  }
  const hi = points.length / 2;
  const lo = hi - 1;
  return [(points[lo]![0] + points[hi]![0]) / 2, (points[lo]![1] + points[hi]![1]) / 2];
}

function escapeXmlAttr(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Converts a RoughJS Drawable into SVG `<path>` elements with rounded caps and joins.
 */
export function drawableToSvgPaths(
  gen: RoughGenerator,
  drawable: Drawable,
  extraAttrs = "",
): string {
  const paths = gen.toPaths(drawable);
  return paths
    .map((p) => {
      const fill = p.fill ?? "none";
      const stroke = p.stroke ?? "none";
      const sw = p.strokeWidth ?? 1;
      return `<path d="${escapeXmlAttr(p.d)}" fill="${escapeXmlAttr(fill)}" stroke="${escapeXmlAttr(stroke)}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"${extraAttrs} />`;
    })
    .join("");
}
