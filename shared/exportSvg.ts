import rough from "roughjs";
import type { RoughGenerator } from "roughjs/bin/generator";
import {
  buildElementMap,
  getArrowPathPoints,
  getSceneBounds,
} from "./geometry";
import {
  type BoardSnapshot,
  type CanvasElement,
  estimateTextDimensions,
  type FontFamily,
  type Point,
} from "./schema";
import {
  drawableToSvgPaths,
  escapeXml,
  getAdaptiveRadius,
  getArrowHeadWings,
  getArrowLabelAnchor,
  getRoughShapeOptions,
  roundedDiamondSvgPath,
  roundedPolylineSvgPath,
  roundedRectSvgPath,
} from "./sketch";
import {
  getCanvasBg,
  getFrameDefaultFill,
  getSurfaceBg,
  resolveFill,
  resolveLabelColor,
  resolveStroke,
  type ThemeMode,
} from "./theme";

function cssFont(family: FontFamily): string {
  if (family === "mono") return "ui-monospace, SFMono-Regular, Menlo, monospace";
  if (family === "hand") return "'Excalifont', 'Virgil', 'Segoe Print', cursive, sans-serif";
  return "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
}

function renderMultilineTextSvg(
  text: string,
  cx: number,
  cy: number,
  fontSize: number,
  fontFamily: FontFamily,
  color: string,
  anchor: "start" | "middle" | "end" = "middle",
): string {
  const lines = text.split("\n");
  const lineHeight = fontSize * 1.35;
  const totalHeight = lines.length * lineHeight;
  const startY = cy - totalHeight / 2 + lineHeight * 0.78;
  const tspans = lines
    .map(
      (line, idx) =>
        `<tspan x="${cx}" y="${(startY + idx * lineHeight).toFixed(1)}">${escapeXml(line)}</tspan>`,
    )
    .join("");
  return `<text font-family="${cssFont(fontFamily)}" font-size="${fontSize}" fill="${escapeXml(color)}" text-anchor="${anchor}">${tspans}</text>`;
}

export interface ExportSvgOptions {
  theme?: ThemeMode;
  embeddedFontCss?: string;
  renderMermaid?: (code: string) => { svg: string; width: number; height: number } | null;
}

export function exportBoardToSvg(board: BoardSnapshot, options?: ExportSvgOptions): string {
  const theme: ThemeMode = options?.theme ?? "light";
  const bgColor = getCanvasBg(theme);
  const bounds = getSceneBounds(board.elements) ?? { x: 0, y: 0, width: 800, height: 600 };
  const pad = 40;
  const vx = Math.floor(bounds.x - pad);
  const vy = Math.floor(bounds.y - pad);
  const vw = Math.ceil(bounds.width + pad * 2);
  const vh = Math.ceil(bounds.height + pad * 2);

  const elementMap = buildElementMap(board.elements);
  const gen = rough.generator();
  const parts: string[] = [];

  for (const el of board.elements) {
    parts.push(renderElementSvg(el, elementMap, gen, bgColor, theme, options?.renderMermaid));
  }

  const fontDefs = options?.embeddedFontCss ? [`<defs><style>${options.embeddedFontCss}</style></defs>`] : [];

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="${vx} ${vy} ${vw} ${vh}">`,
    ...fontDefs,
    `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${bgColor}" />`,
    ...parts,
    `</svg>`,
  ].join("\n");
}

function renderElementSvg(
  el: CanvasElement,
  elementMap: ReadonlyMap<string, CanvasElement>,
  gen: RoughGenerator,
  bgColor: string,
  theme: ThemeMode,
  renderMermaid?: (code: string) => { svg: string; width: number; height: number } | null,
): string {
  const stroke = resolveStroke(el.stroke, theme);
  const fillStyle = el.fillStyle;
  const resolvedFill = resolveFill(el.fill, fillStyle, theme);
  const hasFill = resolvedFill !== "transparent";
  const fillAttr = hasFill ? resolvedFill : "none";
  const opacityAttr = el.opacity < 1 ? ` opacity="${el.opacity}"` : "";

  if (el.type === "frame") {
    const useDefaultFill =
      !hasFill || (theme === "dark" && el.fill === "rgba(37, 99, 235, 0.04)");
    const frameFill = useDefaultFill ? getFrameDefaultFill(theme) : resolvedFill;
    const labelFont = el.fontFamily;
    const labelHtml = el.label
      ? `<text x="${el.x + 12}" y="${el.y + 22}" font-family="${cssFont(labelFont)}" font-size="14" fill="${escapeXml(stroke)}">${escapeXml(el.label)}</text>`
      : "";
    if (el.roughness > 0.05) {
      const drawable = gen.path(roundedRectSvgPath(el.x, el.y, el.width, el.height, 14), {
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
      return `<g${opacityAttr}>${drawableToSvgPaths(gen, drawable)}${labelHtml}</g>`;
    }
    return `<g${opacityAttr}><rect x="${el.x}" y="${el.y}" width="${el.width}" height="${el.height}" rx="12" fill="${escapeXml(frameFill)}" stroke="${escapeXml(stroke)}" stroke-width="1.5" stroke-dasharray="6 4" />${labelHtml}</g>`;
  }

  if (el.type === "rectangle") {
    const rx = getAdaptiveRadius(el.width, el.height, el.rounded);
    const labelColor = resolveLabelColor(el.stroke, el.fill, fillStyle, theme);
    const label = el.label
      ? renderMultilineTextSvg(
          el.label,
          el.x + el.width / 2,
          el.y + el.height / 2,
          el.fontSize,
          el.fontFamily,
          labelColor,
        )
      : "";
    if (el.roughness > 0.05) {
      const drawable = gen.path(
        roundedRectSvgPath(el.x, el.y, el.width, el.height, rx),
        getRoughShapeOptions(el, stroke, resolvedFill, hasFill),
      );
      return `<g${opacityAttr}>${drawableToSvgPaths(gen, drawable)}${label}</g>`;
    }
    return `<g${opacityAttr}><rect x="${el.x}" y="${el.y}" width="${el.width}" height="${el.height}" rx="${rx}" fill="${escapeXml(fillAttr)}" stroke="${escapeXml(stroke)}" stroke-width="${el.strokeWidth}" />${label}</g>`;
  }

  if (el.type === "ellipse") {
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    const labelColor = resolveLabelColor(el.stroke, el.fill, fillStyle, theme);
    const label = el.label
      ? renderMultilineTextSvg(el.label, cx, cy, el.fontSize, el.fontFamily, labelColor)
      : "";
    if (el.roughness > 0.05) {
      const drawable = gen.ellipse(
        cx,
        cy,
        el.width,
        el.height,
        getRoughShapeOptions(el, stroke, resolvedFill, hasFill),
      );
      return `<g${opacityAttr}>${drawableToSvgPaths(gen, drawable)}${label}</g>`;
    }
    return `<g${opacityAttr}><ellipse cx="${cx}" cy="${cy}" rx="${el.width / 2}" ry="${el.height / 2}" fill="${escapeXml(fillAttr)}" stroke="${escapeXml(stroke)}" stroke-width="${el.strokeWidth}" />${label}</g>`;
  }

  if (el.type === "diamond") {
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    const diamondPath = roundedDiamondSvgPath(el.x, el.y, el.width, el.height);
    const labelColor = resolveLabelColor(el.stroke, el.fill, fillStyle, theme);
    const label = el.label
      ? renderMultilineTextSvg(el.label, cx, cy, el.fontSize, el.fontFamily, labelColor)
      : "";
    if (el.roughness > 0.05) {
      const drawable = gen.path(
        diamondPath,
        getRoughShapeOptions(el, stroke, resolvedFill, hasFill),
      );
      return `<g${opacityAttr}>${drawableToSvgPaths(gen, drawable)}${label}</g>`;
    }
    return `<g${opacityAttr}><path d="${escapeXml(diamondPath)}" fill="${escapeXml(fillAttr)}" stroke="${escapeXml(stroke)}" stroke-width="${el.strokeWidth}" stroke-linejoin="round" />${label}</g>`;
  }

  if (el.type === "text") {
    const anchor = el.align === "center" ? "middle" : el.align === "right" ? "end" : "start";
    const tx =
      el.align === "center"
        ? el.x + el.width / 2
        : el.align === "right"
          ? el.x + el.width
          : el.x;
    return `<g${opacityAttr}>${renderMultilineTextSvg(
      el.text,
      tx,
      el.y + el.height / 2,
      el.fontSize,
      el.fontFamily,
      stroke,
      anchor,
    )}</g>`;
  }

  if (el.type === "freedraw") {
    const pts = el.points.map(([px, py]) => `${(el.x + px).toFixed(1)},${(el.y + py).toFixed(1)}`).join(" ");
    return `<polyline${opacityAttr} points="${pts}" fill="none" stroke="${escapeXml(stroke)}" stroke-width="${el.strokeWidth}" stroke-linecap="round" stroke-linejoin="round" />`;
  }

  if (el.type === "arrow") {
    const { points, controlPoint } = getArrowPathPoints(el, elementMap);
    if (points.length < 2) return "";
    const start = points[0]!;
    const end = points[points.length - 1]!;
    const pathD = controlPoint
      ? `M ${start[0].toFixed(2)} ${start[1].toFixed(2)} Q ${controlPoint[0].toFixed(2)} ${controlPoint[1].toFixed(2)} ${end[0].toFixed(2)} ${end[1].toFixed(2)}`
      : points.length > 2
        ? roundedPolylineSvgPath(points, 14)
        : `M ${start[0].toFixed(2)} ${start[1].toFixed(2)} L ${end[0].toFixed(2)} ${end[1].toFixed(2)}`;

    let shaftSvg = "";
    if (el.roughness > 0.05) {
      const shaftDrawable = gen.path(pathD, {
        seed: el.seed,
        roughness: el.roughness * 0.85,
        bowing: 1.15,
        stroke,
        strokeWidth: el.strokeWidth,
        strokeLineDash: el.dashed ? [8, 7] : undefined,
        disableMultiStroke: el.dashed,
      });
      shaftSvg = drawableToSvgPaths(gen, shaftDrawable);
    } else {
      const dash = el.dashed ? ` stroke-dasharray="7 5"` : "";
      shaftSvg = `<path d="${escapeXml(pathD)}" fill="none" stroke="${escapeXml(stroke)}" stroke-width="${el.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${dash} />`;
    }

    const heads: string[] = [];
    if (el.endArrow === "arrow") {
      const from = controlPoint ?? points[points.length - 2]!;
      heads.push(arrowHeadSvg(gen, from, end, stroke, el.strokeWidth, el.roughness, el.seed + 11));
    }
    if (el.startArrow === "arrow") {
      const from = controlPoint ?? points[1]!;
      heads.push(arrowHeadSvg(gen, from, start, stroke, el.strokeWidth, el.roughness, el.seed + 23));
    }

    let labelSvg = "";
    if (el.label) {
      const [lx, ly] = getArrowLabelAnchor(points, controlPoint);
      const dims = estimateTextDimensions(el.label, 13, el.fontFamily);
      const bw = Math.max(40, dims.width + 14);
      const bh = Math.max(24, dims.height + 6);
      labelSvg =
        `<rect x="${(lx - bw / 2).toFixed(1)}" y="${(ly - bh / 2).toFixed(1)}" width="${bw}" height="${bh}" rx="6" fill="${bgColor}" />` +
        renderMultilineTextSvg(el.label, lx, ly, 13, el.fontFamily, stroke);
    }

    return `<g${opacityAttr}>${shaftSvg}${heads.join("")}${labelSvg}</g>`;
  }

  if (renderMermaid) {
    const rendered = renderMermaid(el.code);
    if (rendered) {
      return `<g${opacityAttr} transform="translate(${el.x}, ${el.y})"><svg width="${el.width}" height="${el.height}" viewBox="-8 -8 ${rendered.width} ${rendered.height}">${rendered.svg.replace(/^<svg[^>]*>|<\/svg>$/g, "")}</svg></g>`;
    }
  }
  const fallbackFill = getSurfaceBg(theme);
  return `<g${opacityAttr}><rect x="${el.x}" y="${el.y}" width="${el.width}" height="${el.height}" rx="8" fill="${fallbackFill}" stroke="${escapeXml(stroke)}" stroke-width="1.5" />${renderMultilineTextSvg("Mermaid Diagram", el.x + el.width / 2, el.y + el.height / 2, 14, "mono", stroke)}</g>`;
}

function arrowHeadSvg(
  gen: RoughGenerator,
  from: Point,
  to: Point,
  stroke: string,
  strokeWidth: number,
  roughness: number,
  seed: number,
): string {
  const [w1, w2] = getArrowHeadWings(from, to, strokeWidth);
  if (roughness > 0.05) {
    const headOpts = {
      seed,
      roughness: Math.min(1.1, roughness * 0.7),
      bowing: 0.8,
      stroke,
      strokeWidth,
      disableMultiStroke: true,
    };
    const d1 = gen.line(to[0], to[1], w1[0], w1[1], headOpts);
    const d2 = gen.line(to[0], to[1], w2[0], w2[1], headOpts);
    return drawableToSvgPaths(gen, d1) + drawableToSvgPaths(gen, d2);
  }
  return `<path d="M ${w1[0].toFixed(1)} ${w1[1].toFixed(1)} L ${to[0].toFixed(1)} ${to[1].toFixed(1)} L ${w2[0].toFixed(1)} ${w2[1].toFixed(1)}" fill="none" stroke="${escapeXml(stroke)}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" />`;
}
