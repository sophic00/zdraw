import rough from "roughjs";
import type { Options } from "roughjs/bin/core";
import type { Point } from "../../shared/schema";
import { roundedPolygonSvgPath, roundedRectSvgPath } from "../../shared/sketch";
import { PELE_THEME_VARS, type ThemeMode } from "../../shared/theme";

function parseStyleProps(styleAttr: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!styleAttr) return out;
  for (const part of styleAttr.split(";")) {
    const idx = part.indexOf(":");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim().toLowerCase();
    const v = part.slice(idx + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}

function getInheritedAttr(el: Element, name: string, svgRoot: Element): string | null {
  let curr: Element | null = el;
  while (curr) {
    const styleProps = parseStyleProps(curr.getAttribute("style"));
    if (styleProps[name]) return styleProps[name]!;
    const attr = curr.getAttribute(name);
    if (attr !== null && attr !== "") return attr;
    if (curr === svgRoot) break;
    curr = curr.parentElement;
  }
  return null;
}

function parseDashArray(raw: string | null): number[] | undefined {
  if (!raw || raw === "none") return undefined;
  const nums = raw
    .split(/[\s,]+/)
    .map((s) => Number(s))
    .filter((n) => Number.isFinite(n) && n > 0);
  return nums.length > 0 ? nums : undefined;
}

function parsePointsAttr(raw: string | null): Point[] {
  if (!raw) return [];
  const nums = raw
    .trim()
    .split(/[\s,]+/)
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n));
  const pts: Point[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    pts.push([nums[i]!, nums[i + 1]!]);
  }
  return pts;
}

function applyRoundCaps(group: SVGGElement): void {
  const paths = group.querySelectorAll("path");
  for (const p of Array.from(paths)) {
    p.setAttribute("stroke-linecap", "round");
    p.setAttribute("stroke-linejoin", "round");
  }
}

const DISALLOWED_SVG_TAGS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "audio",
  "video",
  "link",
  "meta",
  "base",
]);

const URL_ATTRS = new Set(["href", "xlink:href", "src", "action", "formaction"]);

function normalizeAttr(value: string): string {
  return value.replace(/[\s\u0000-\u001F\u007F]+/g, "").toLowerCase();
}

function isUnsafeUrl(value: string): boolean {
  const normalized = normalizeAttr(value);
  return (
    normalized.startsWith("javascript:") ||
    normalized.startsWith("vbscript:") ||
    normalized.startsWith("data:")
  );
}

function isUnsafeStyle(value: string): boolean {
  const normalized = normalizeAttr(value);
  return (
    normalized.includes("javascript:") ||
    normalized.includes("expression(") ||
    normalized.includes("@import")
  );
}

function sanitizeSvgElement(root: Element): void {
  const all = [root, ...Array.from(root.querySelectorAll("*"))];
  for (const el of all) {
    if (el !== root && DISALLOWED_SVG_TAGS.has(el.tagName.toLowerCase())) {
      el.remove();
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (URL_ATTRS.has(name) && isUnsafeUrl(attr.value)) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === "style" && isUnsafeStyle(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  }
}

function stripUnsafeSvgMarkup(svgMarkup: string): string {
  return svgMarkup
    .replace(/<(script|foreignobject|iframe|object|embed|audio|video|link|meta|base)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<(script|foreignobject|iframe|object|embed|audio|video|link|meta|base)\b[^>]*\/?>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(?:xlink:)?href\s*=\s*(?:"\s*(?:javascript|vbscript|data):[^"]*"|'\s*(?:javascript|vbscript|data):[^']*')/gi, "");
}

/**
 * Converts a Pele Mermaid SVG into Excalidraw-style hand-drawn RoughJS shapes
 * while preserving text labels, layout geometry, and CSS theme variables.
 */
export function sketchifyMermaidSvg(svgMarkup: string, seed = 1): string {
  if (typeof DOMParser === "undefined" || typeof XMLSerializer === "undefined") {
    return stripUnsafeSvgMarkup(svgMarkup);
  }

  const doc = new DOMParser().parseFromString(svgMarkup, "image/svg+xml");
  if (doc.querySelector("parsererror")) {
    return "";
  }

  const svgEl = doc.documentElement;
  if (svgEl.tagName.toLowerCase() !== "svg") {
    return "";
  }

  sanitizeSvgElement(svgEl);

  const vb = svgEl.getAttribute("viewBox");
  if (vb) {
    const parts = vb
      .trim()
      .split(/[\s,]+/)
      .map((n) => Number(n));
    if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
      const [vx, vy, vw, vh] = parts as [number, number, number, number];
      svgEl.setAttribute("viewBox", `${vx - 8} ${vy - 8} ${vw + 16} ${vh + 16}`);
    }
  }

  const rc = rough.svg(svgEl as unknown as SVGSVGElement);
  const targets = Array.from(
    svgEl.querySelectorAll("rect, polygon, circle, ellipse, line, path, polyline"),
  );

  let localSeed = Math.max(1, Math.abs(Math.floor(seed)) || 1);

  for (const node of targets) {
    const cls = node.getAttribute("class") ?? "";
    if (cls.split(/\s+/).includes("pele-marker")) continue;

    const rawFill = getInheritedAttr(node, "fill", svgEl) ?? "none";
    const rawStroke = getInheritedAttr(node, "stroke", svgEl) ?? "none";

    // Keep edge-label background mask rects flat & clean behind labels
    if (
      node.tagName.toLowerCase() === "rect" &&
      node.closest(".pele-edge-label") &&
      rawStroke === "none"
    ) {
      continue;
    }

    if (rawFill === "none" && rawStroke === "none") continue;

    const hasFill = rawFill !== "none" && rawFill !== "transparent";
    const hasStroke = rawStroke !== "none" && rawStroke !== "transparent";
    const dashArray = parseDashArray(getInheritedAttr(node, "stroke-dasharray", svgEl));
    const swRaw = Number(getInheritedAttr(node, "stroke-width", svgEl));
    const baseStrokeWidth = Number.isFinite(swRaw) && swRaw > 0 ? swRaw : 1.5;

    localSeed = (localSeed * 1664525 + 1013904223) >>> 0 || 1;
    const tag = node.tagName.toLowerCase();

    const baseOpts: Options = {
      seed: localSeed,
      stroke: hasStroke ? rawStroke : "none",
      strokeWidth: baseStrokeWidth,
      fill: hasFill ? rawFill : undefined,
      fillStyle: hasFill ? "hachure" : undefined,
      hachureGap: 6,
      fillWeight: 0.9,
      hachureAngle: -41,
      bowing: hasFill ? 1.1 : 1.0,
      roughness: hasFill ? 1.25 : 1.0,
      curveFitting: 0.95,
      curveStepCount: 9,
      strokeLineDash: dashArray,
      disableMultiStroke: Boolean(dashArray),
    };

    let roughGroup: SVGGElement | null = null;
    try {
      if (tag === "rect") {
        const x = Number(node.getAttribute("x") ?? "0");
        const y = Number(node.getAttribute("y") ?? "0");
        const w = Number(node.getAttribute("width") ?? "0");
        const h = Number(node.getAttribute("height") ?? "0");
        if (w <= 0 || h <= 0) continue;
        const rxAttr = Number(node.getAttribute("rx"));
        const styleProps = parseStyleProps(node.getAttribute("style"));
        const hasVarRx = Boolean(styleProps.rx);
        const rx =
          Number.isFinite(rxAttr) && rxAttr > 0
            ? rxAttr
            : hasVarRx
              ? Math.min(Math.min(w, h) * 0.22, 12)
              : 0;
        roughGroup = rc.path(roundedRectSvgPath(x, y, w, h, rx), baseOpts);
      } else if (tag === "polygon") {
        const pts = parsePointsAttr(node.getAttribute("points"));
        if (pts.length < 3) continue;
        roughGroup = rc.path(roundedPolygonSvgPath(pts, 0.14), baseOpts);
      } else if (tag === "polyline") {
        const pts = parsePointsAttr(node.getAttribute("points"));
        if (pts.length < 2) continue;
        roughGroup = rc.linearPath(pts, { ...baseOpts, fill: undefined });
      } else if (tag === "circle") {
        const cx = Number(node.getAttribute("cx") ?? "0");
        const cy = Number(node.getAttribute("cy") ?? "0");
        const r = Number(node.getAttribute("r") ?? "0");
        if (r <= 0) continue;
        roughGroup = rc.circle(cx, cy, r * 2, baseOpts);
      } else if (tag === "ellipse") {
        const cx = Number(node.getAttribute("cx") ?? "0");
        const cy = Number(node.getAttribute("cy") ?? "0");
        const rx = Number(node.getAttribute("rx") ?? "0");
        const ry = Number(node.getAttribute("ry") ?? "0");
        if (rx <= 0 || ry <= 0) continue;
        roughGroup = rc.ellipse(cx, cy, rx * 2, ry * 2, baseOpts);
      } else if (tag === "line") {
        const x1 = Number(node.getAttribute("x1") ?? "0");
        const y1 = Number(node.getAttribute("y1") ?? "0");
        const x2 = Number(node.getAttribute("x2") ?? "0");
        const y2 = Number(node.getAttribute("y2") ?? "0");
        roughGroup = rc.line(x1, y1, x2, y2, { ...baseOpts, fill: undefined });
      } else if (tag === "path") {
        const d = node.getAttribute("d");
        if (!d || !d.trim()) continue;
        roughGroup = rc.path(d, baseOpts);
      }
    } catch {
      continue;
    }

    if (!roughGroup) continue;

    const imported = doc.importNode(roughGroup, true) as SVGGElement;
    applyRoundCaps(imported);
    const transform = node.getAttribute("transform");
    if (transform) imported.setAttribute("transform", transform);
    if (cls) imported.setAttribute("class", cls);
    const opacity = node.getAttribute("opacity");
    if (opacity) imported.setAttribute("opacity", opacity);

    node.replaceWith(imported);
  }

  return new XMLSerializer().serializeToString(svgEl);
}

/**
 * Replaces Pele CSS variables with concrete light/dark palette values so
 * exported standalone SVGs and PNGs render accurately outside the page CSS.
 */
export function inlinePeleThemeVars(svgMarkup: string, theme: ThemeMode): string {
  const palette = PELE_THEME_VARS[theme];
  const vars: Record<string, string> = {
    "--_bg": palette.bg,
    "--_fg": palette.fg,
    "--_m": palette.muted,
    "--_l": palette.line,
    "--_s": palette.surface,
    "--_a": palette.surfaceAlt,
    "--_b": palette.border,
    "--_c": palette.accent,
  };

  const handFont = "'Excalifont', 'Virgil', 'Segoe Print', cursive, sans-serif";
  const monoFont = "ui-monospace, SFMono-Regular, Menlo, monospace";

  let out = svgMarkup
    .replace(/var\(--pele-font,\s*[^)]+\)/g, handFont)
    .replace(/var\(--pele-font-mono,\s*[^)]+\)/g, monoFont)
    .replace(/var\(--_fm\)/g, monoFont)
    .replace(/var\(--_r\)/g, "10px");

  for (const [key, val] of Object.entries(vars)) {
    out = out.replace(new RegExp(`var\\(${key}\\)`, "g"), val);
  }

  return out;
}
