import {
  buildElementMap,
  getArrowPathPoints,
  getSceneBounds,
} from "./geometry";
import type { BoardSnapshot, CanvasElement, FontFamily } from "./schema";

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function cssFont(family: FontFamily): string {
  if (family === "mono") return "ui-monospace, SFMono-Regular, Menlo, monospace";
  if (family === "hand") return "'Segoe Print', 'Bradley Hand', cursive, sans-serif";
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
  theme?: "light" | "dark";
  renderMermaid?: (code: string) => { svg: string; width: number; height: number } | null;
}

export function exportBoardToSvg(board: BoardSnapshot, options?: ExportSvgOptions): string {
  const theme = options?.theme ?? "light";
  const bgColor = theme === "dark" ? "#0B1120" : "#F8FAFC";
  const defaultInk = theme === "dark" ? "#E2E8F0" : "#0F172A";
  const bounds = getSceneBounds(board.elements) ?? { x: 0, y: 0, width: 800, height: 600 };
  const pad = 40;
  const vx = Math.floor(bounds.x - pad);
  const vy = Math.floor(bounds.y - pad);
  const vw = Math.ceil(bounds.width + pad * 2);
  const vh = Math.ceil(bounds.height + pad * 2);

  const elementMap = buildElementMap(board.elements);
  const parts: string[] = [];

  for (const el of board.elements) {
    parts.push(renderElementSvg(el, elementMap, bgColor, defaultInk, options?.renderMermaid));
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="${vx} ${vy} ${vw} ${vh}">`,
    `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${bgColor}" />`,
    ...parts,
    `</svg>`,
  ].join("\n");
}

function resolveInk(color: string, themeInk: string): string {
  return color === "#0F172A" ? themeInk : color;
}

function renderElementSvg(
  el: CanvasElement,
  elementMap: ReadonlyMap<string, CanvasElement>,
  bgColor: string,
  themeInk: string,
  renderMermaid?: (code: string) => { svg: string; width: number; height: number } | null,
): string {
  const stroke = resolveInk(el.stroke, themeInk);
  const fill = el.fill === "transparent" ? "none" : el.fill;
  const opacityAttr = el.opacity < 1 ? ` opacity="${el.opacity}"` : "";

  if (el.type === "frame") {
    const labelHtml = el.label
      ? `<text x="${el.x + 12}" y="${el.y + 20}" font-family="${cssFont("sans")}" font-size="13" font-weight="600" fill="${escapeXml(stroke)}">${escapeXml(el.label)}</text>`
      : "";
    return `<g${opacityAttr}><rect x="${el.x}" y="${el.y}" width="${el.width}" height="${el.height}" rx="12" fill="${escapeXml(fill)}" stroke="${escapeXml(stroke)}" stroke-width="1.5" stroke-dasharray="6 4" />${labelHtml}</g>`;
  }

  if (el.type === "rectangle") {
    const rx = el.rounded ? 10 : 0;
    const label = el.label
      ? renderMultilineTextSvg(
          el.label,
          el.x + el.width / 2,
          el.y + el.height / 2,
          el.fontSize,
          el.fontFamily,
          stroke,
        )
      : "";
    return `<g${opacityAttr}><rect x="${el.x}" y="${el.y}" width="${el.width}" height="${el.height}" rx="${rx}" fill="${escapeXml(fill)}" stroke="${escapeXml(stroke)}" stroke-width="${el.strokeWidth}" />${label}</g>`;
  }

  if (el.type === "ellipse") {
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    const label = el.label
      ? renderMultilineTextSvg(el.label, cx, cy, el.fontSize, el.fontFamily, stroke)
      : "";
    return `<g${opacityAttr}><ellipse cx="${cx}" cy="${cy}" rx="${el.width / 2}" ry="${el.height / 2}" fill="${escapeXml(fill)}" stroke="${escapeXml(stroke)}" stroke-width="${el.strokeWidth}" />${label}</g>`;
  }

  if (el.type === "diamond") {
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    const pts = `${cx},${el.y} ${el.x + el.width},${cy} ${cx},${el.y + el.height} ${el.x},${cy}`;
    const label = el.label
      ? renderMultilineTextSvg(el.label, cx, cy, el.fontSize, el.fontFamily, stroke)
      : "";
    return `<g${opacityAttr}><polygon points="${pts}" fill="${escapeXml(fill)}" stroke="${escapeXml(stroke)}" stroke-width="${el.strokeWidth}" stroke-linejoin="round" />${label}</g>`;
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
    const dash = el.dashed ? ` stroke-dasharray="7 5"` : "";
    let pathD = "";
    if (controlPoint) {
      const start = points[0]!;
      const end = points[points.length - 1]!;
      pathD = `M ${start[0].toFixed(1)} ${start[1].toFixed(1)} Q ${controlPoint[0].toFixed(1)} ${controlPoint[1].toFixed(1)} ${end[0].toFixed(1)} ${end[1].toFixed(1)}`;
    } else {
      pathD = points
        .map(([px, py], i) => `${i === 0 ? "M" : "L"} ${px.toFixed(1)} ${py.toFixed(1)}`)
        .join(" ");
    }

    const heads: string[] = [];
    if (el.endArrow === "arrow") {
      const p1 = points[points.length - 2]!;
      const p2 = points[points.length - 1]!;
      heads.push(arrowHeadSvg(p1[0], p1[1], p2[0], p2[1], stroke, el.strokeWidth));
    }
    if (el.startArrow === "arrow") {
      const p1 = points[1]!;
      const p2 = points[0]!;
      heads.push(arrowHeadSvg(p1[0], p1[1], p2[0], p2[1], stroke, el.strokeWidth));
    }

    let labelSvg = "";
    if (el.label) {
      const mid = controlPoint ?? points[Math.floor(points.length / 2)]!;
      const lx = controlPoint
        ? 0.25 * points[0]![0] + 0.5 * controlPoint[0] + 0.25 * points[points.length - 1]![0]
        : mid[0];
      const ly = controlPoint
        ? 0.25 * points[0]![1] + 0.5 * controlPoint[1] + 0.25 * points[points.length - 1]![1]
        : mid[1];
      const bw = Math.max(40, el.label.length * 8 + 14);
      labelSvg = `<rect x="${lx - bw / 2}" y="${ly - 12}" width="${bw}" height="24" rx="6" fill="${bgColor}" />` +
        renderMultilineTextSvg(el.label, lx, ly, 13, el.fontFamily, stroke);
    }

    return `<g${opacityAttr}><path d="${pathD}" fill="none" stroke="${escapeXml(stroke)}" stroke-width="${el.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${dash} />${heads.join("")}${labelSvg}</g>`;
  }

  // mermaid
  if (renderMermaid) {
    const rendered = renderMermaid(el.code);
    if (rendered) {
      return `<g${opacityAttr} transform="translate(${el.x}, ${el.y})"><svg width="${el.width}" height="${el.height}" viewBox="0 0 ${rendered.width} ${rendered.height}">${rendered.svg.replace(/^<svg[^>]*>|<\/svg>$/g, "")}</svg></g>`;
    }
  }
  return `<g${opacityAttr}><rect x="${el.x}" y="${el.y}" width="${el.width}" height="${el.height}" rx="8" fill="#FFFFFF" stroke="${escapeXml(stroke)}" stroke-width="1.5" />${renderMultilineTextSvg("Mermaid Diagram", el.x + el.width / 2, el.y + el.height / 2, 14, "mono", stroke)}</g>`;
}

function arrowHeadSvg(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  stroke: string,
  strokeWidth: number,
): string {
  const angle = Math.atan2(toY - fromY, toX - fromX);
  const len = 11 + strokeWidth;
  const spread = Math.PI / 6.5;
  const x1 = toX - len * Math.cos(angle - spread);
  const y1 = toY - len * Math.sin(angle - spread);
  const x2 = toX - len * Math.cos(angle + spread);
  const y2 = toY - len * Math.sin(angle + spread);
  return `<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${toX.toFixed(1)} ${toY.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="${escapeXml(stroke)}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" />`;
}
