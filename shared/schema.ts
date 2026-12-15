import { z } from "zod";

export const INK_PALETTE = [
  { name: "Ink", value: "#0F172A" },
  { name: "Slate", value: "#475569" },
  { name: "Cobalt", value: "#2563EB" },
  { name: "Teal", value: "#0D9488" },
  { name: "Amber", value: "#D97706" },
  { name: "Coral", value: "#E11D48" },
  { name: "Violet", value: "#7C3AED" },
] as const;

export const FILL_PALETTE = [
  { name: "None", value: "transparent" },
  { name: "Paper", value: "#F1F5F9" },
  { name: "Cobalt Tint", value: "#DBEAFE" },
  { name: "Teal Tint", value: "#CCFBF1" },
  { name: "Amber Tint", value: "#FEF3C7" },
  { name: "Coral Tint", value: "#FFE4E6" },
  { name: "Violet Tint", value: "#EDE9FE" },
] as const;

export const FontFamilySchema = z.enum(["sans", "mono", "hand"]);
export type FontFamily = z.infer<typeof FontFamilySchema>;

export const FillStyleSchema = z.enum(["hachure", "cross-hatch", "solid"]);
export type FillStyle = z.infer<typeof FillStyleSchema>;

export const ArrowHeadSchema = z.enum(["none", "arrow"]);
export type ArrowHead = z.infer<typeof ArrowHeadSchema>;

export const ArrowRoutingSchema = z.enum(["straight", "curved", "orthogonal"]);
export type ArrowRouting = z.infer<typeof ArrowRoutingSchema>;

export const TextAlignSchema = z.enum(["left", "center", "right"]);
export type TextAlign = z.infer<typeof TextAlignSchema>;

export const BackgroundStyleSchema = z.enum(["dots", "grid", "none"]);
export type BackgroundStyle = z.infer<typeof BackgroundStyleSchema>;

export const SKETCH_DEFAULTS = {
  stroke: "#0F172A",
  fill: "transparent",
  fillStyle: "hachure" as FillStyle,
  strokeWidth: 2,
  roughness: 1.5,
  frameRoughness: 1.0,
  fontFamily: "hand" as FontFamily,
} as const;

export const PointTupleSchema = z.tuple([z.number().finite(), z.number().finite()]);
export type Point = [number, number];

export const BaseElementFields = {
  id: z.string().min(1).max(128),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(0),
  height: z.number().finite().min(0),
  stroke: z.string().min(1).max(32).default(SKETCH_DEFAULTS.stroke),
  fill: z.string().min(1).max(32).default(SKETCH_DEFAULTS.fill),
  fillStyle: FillStyleSchema.default(SKETCH_DEFAULTS.fillStyle),
  strokeWidth: z.number().finite().min(0.5).max(16).default(SKETCH_DEFAULTS.strokeWidth),
  roughness: z.number().finite().min(0).max(4).default(SKETCH_DEFAULTS.roughness),
  opacity: z.number().finite().min(0).max(1).default(1),
  zIndex: z.number().finite().default(0),
  seed: z.number().int().positive().default(1),
  label: z.string().max(4000).optional(),
  fontSize: z.number().finite().min(8).max(96).default(15),
  fontFamily: FontFamilySchema.default(SKETCH_DEFAULTS.fontFamily),
};

export const RectangleElementSchema = z.object({
  ...BaseElementFields,
  type: z.literal("rectangle"),
  rounded: z.boolean().default(true),
});

export const EllipseElementSchema = z.object({
  ...BaseElementFields,
  type: z.literal("ellipse"),
});

export const DiamondElementSchema = z.object({
  ...BaseElementFields,
  type: z.literal("diamond"),
});

export const FrameElementSchema = z.object({
  ...BaseElementFields,
  type: z.literal("frame"),
});

export const TextElementSchema = z.object({
  ...BaseElementFields,
  type: z.literal("text"),
  text: z.string().max(8000),
  align: TextAlignSchema.default("left"),
});

export const ArrowElementSchema = z.object({
  ...BaseElementFields,
  type: z.literal("arrow"),
  points: z.array(PointTupleSchema).min(2),
  startId: z.string().min(1).max(128).optional(),
  endId: z.string().min(1).max(128).optional(),
  startArrow: ArrowHeadSchema.default("none"),
  endArrow: ArrowHeadSchema.default("arrow"),
  dashed: z.boolean().default(false),
  routing: ArrowRoutingSchema.default("straight"),
});

export const FreedrawElementSchema = z.object({
  ...BaseElementFields,
  type: z.literal("freedraw"),
  points: z.array(PointTupleSchema).min(1),
});

export const MermaidElementSchema = z.object({
  ...BaseElementFields,
  type: z.literal("mermaid"),
  code: z.string().min(1).max(32000),
});

export const CanvasElementSchema = z.discriminatedUnion("type", [
  RectangleElementSchema,
  EllipseElementSchema,
  DiamondElementSchema,
  FrameElementSchema,
  TextElementSchema,
  ArrowElementSchema,
  FreedrawElementSchema,
  MermaidElementSchema,
]);

export type CanvasElement = z.infer<typeof CanvasElementSchema>;
export type RectangleElement = z.infer<typeof RectangleElementSchema>;
export type EllipseElement = z.infer<typeof EllipseElementSchema>;
export type DiamondElement = z.infer<typeof DiamondElementSchema>;
export type FrameElement = z.infer<typeof FrameElementSchema>;
export type TextElement = z.infer<typeof TextElementSchema>;
export type ArrowElement = z.infer<typeof ArrowElementSchema>;
export type FreedrawElement = z.infer<typeof FreedrawElementSchema>;
export type MermaidElement = z.infer<typeof MermaidElementSchema>;

/**
 * Upgrades pre-Excalidraw persisted element defaults (`sans` font, `1.2`/`1.15`
 * roughness, `0` frame roughness) to current sketch defaults.
 */
export function migrateLegacyElementStyle(el: CanvasElement): {
  element: CanvasElement;
  changed: boolean;
} {
  let changed = false;
  const next = { ...el };

  if (next.fontFamily === "sans") {
    next.fontFamily = SKETCH_DEFAULTS.fontFamily;
    changed = true;
  }
  if (next.type === "frame" && next.roughness === 0) {
    next.roughness = SKETCH_DEFAULTS.frameRoughness;
    changed = true;
  } else if (next.roughness === 1.2 || next.roughness === 1.15) {
    next.roughness = SKETCH_DEFAULTS.roughness;
    changed = true;
  }

  return { element: next, changed };
}

export const BoardMetaSchema = z.object({
  id: z.string().min(1).max(128),
  title: z.string().min(1).max(160),
  background: BackgroundStyleSchema.default("dots"),
  shareToken: z.string().min(1).nullable().default(null),
  version: z.number().int().nonnegative().default(0),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export const BoardSnapshotSchema = BoardMetaSchema.extend({
  elements: z.array(CanvasElementSchema),
});

export const BoardSummarySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  shareToken: z.string().nullable(),
  elementCount: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export type BoardMeta = z.infer<typeof BoardMetaSchema>;
export type BoardSnapshot = z.infer<typeof BoardSnapshotSchema>;
export type BoardSummary = z.infer<typeof BoardSummarySchema>;

const FORK_COPY_SUFFIX_RE = /^(.+?)\s+\(Copy(?:\s+([1-9]\d*))?\)$/;

export function defaultForkTitle(sourceTitle: string): string {
  const trimmed = sourceTitle.trim() || "Untitled Board";
  const match = trimmed.match(FORK_COPY_SUFFIX_RE);
  let base = trimmed;
  let suffix = " (Copy)";
  if (match) {
    const prev = match[2] ? Number(match[2]) : 1;
    if (Number.isSafeInteger(prev + 1)) {
      base = match[1]!.trimEnd();
      suffix = ` (Copy ${prev + 1})`;
    }
  }
  return `${base.slice(0, 160 - suffix.length).trimEnd()}${suffix}`;
}

export function seedFromId(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 2147483646 + 1;
}

export function estimateTextDimensions(
  text: string,
  fontSize = 15,
  fontFamily: FontFamily = "hand",
): { width: number; height: number } {
  const lines = text.split("\n");
  const charWidthFactor = fontFamily === "mono" ? 0.62 : fontFamily === "hand" ? 0.6 : 0.56;
  let maxCols = 0;
  for (const line of lines) {
    if (line.length > maxCols) maxCols = line.length;
  }
  const lineHeight = Math.round(fontSize * 1.38);
  const width = Math.max(24, Math.ceil(maxCols * fontSize * charWidthFactor) + 8);
  const height = Math.max(lineHeight, lines.length * lineHeight + 6);
  return { width, height };
}

export const TEXT_SIZE_PRESETS = [
  { label: "S", size: 15 },
  { label: "M", size: 20 },
  { label: "L", size: 28 },
  { label: "XL", size: 40 },
] as const;

export function clampFontSize(size: number): number {
  return Math.min(96, Math.max(8, Math.round(size)));
}

/** Font size + box that exactly fits `text` at that size. */
export function fitTextBox(
  text: string,
  fontSize: number,
  fontFamily: FontFamily,
): { fontSize: number; width: number; height: number } {
  const fs = clampFontSize(fontSize);
  const dims = estimateTextDimensions(text, fs, fontFamily);
  return { fontSize: fs, width: dims.width, height: dims.height };
}

export function newElementId(prefix = "el"): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

export type PartialElementInput =
  | (Partial<RectangleElement> & { type: "rectangle" })
  | (Partial<EllipseElement> & { type: "ellipse" })
  | (Partial<DiamondElement> & { type: "diamond" })
  | (Partial<FrameElement> & { type: "frame" })
  | (Partial<TextElement> & { type: "text"; text: string })
  | (Partial<ArrowElement> & { type: "arrow" })
  | (Partial<FreedrawElement> & { type: "freedraw"; points: Point[] })
  | (Partial<MermaidElement> & { type: "mermaid"; code: string });

export function createElement(input: PartialElementInput): CanvasElement {
  const id = input.id ?? newElementId(input.type.slice(0, 4));
  const fontSize = input.fontSize ?? 15;
  const fontFamily = input.fontFamily ?? SKETCH_DEFAULTS.fontFamily;
  const base = {
    id,
    x: input.x ?? 0,
    y: input.y ?? 0,
    stroke: input.stroke ?? SKETCH_DEFAULTS.stroke,
    fill: input.fill ?? SKETCH_DEFAULTS.fill,
    fillStyle: input.fillStyle ?? SKETCH_DEFAULTS.fillStyle,
    strokeWidth: input.strokeWidth ?? SKETCH_DEFAULTS.strokeWidth,
    roughness: input.roughness ?? SKETCH_DEFAULTS.roughness,
    opacity: input.opacity ?? 1,
    zIndex: input.zIndex ?? 0,
    seed: input.seed ?? seedFromId(id),
    label: input.label,
    fontSize,
    fontFamily,
  };

  if (input.type === "text") {
    const measured = estimateTextDimensions(input.text, fontSize, fontFamily);
    return TextElementSchema.parse({
      ...base,
      type: "text",
      text: input.text,
      align: input.align ?? "left",
      width: input.width ?? measured.width,
      height: input.height ?? measured.height,
    });
  }

  if (input.type === "arrow") {
    const points = input.points && input.points.length >= 2 ? input.points : [[0, 0], [120, 0]];
    return ArrowElementSchema.parse({
      ...base,
      zIndex: input.zIndex ?? 10,
      type: "arrow",
      width: input.width ?? 0,
      height: input.height ?? 0,
      points,
      startId: input.startId,
      endId: input.endId,
      startArrow: input.startArrow ?? "none",
      endArrow: input.endArrow ?? "arrow",
      dashed: input.dashed ?? false,
      routing: input.routing ?? "straight",
    });
  }

  if (input.type === "freedraw") {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of input.points) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    const w = input.width ?? Math.max(1, maxX - (Number.isFinite(minX) ? minX : 0));
    const h = input.height ?? Math.max(1, maxY - (Number.isFinite(minY) ? minY : 0));
    return FreedrawElementSchema.parse({
      ...base,
      type: "freedraw",
      width: w,
      height: h,
      points: input.points,
    });
  }

  if (input.type === "mermaid") {
    return MermaidElementSchema.parse({
      ...base,
      type: "mermaid",
      width: input.width ?? 480,
      height: input.height ?? 320,
      code: input.code,
    });
  }

  if (input.type === "frame") {
    return FrameElementSchema.parse({
      ...base,
      type: "frame",
      width: input.width ?? 360,
      height: input.height ?? 240,
      fill: input.fill ?? "rgba(37, 99, 235, 0.04)",
      fillStyle: input.fillStyle ?? "solid",
      stroke: input.stroke ?? "#94A3B8",
      roughness: input.roughness ?? SKETCH_DEFAULTS.frameRoughness,
      zIndex: input.zIndex ?? -10,
    });
  }

  // rectangle, ellipse, diamond: auto-size from label if dimensions omitted
  let defaultWidth = 160;
  let defaultHeight = 64;
  if (input.label) {
    const measured = estimateTextDimensions(input.label, fontSize, fontFamily);
    const padX = input.type === "diamond" ? 56 : 36;
    const padY = input.type === "diamond" ? 36 : 24;
    defaultWidth = Math.max(140, measured.width + padX);
    defaultHeight = Math.max(56, measured.height + padY);
  }

  if (input.type === "rectangle") {
    return RectangleElementSchema.parse({
      ...base,
      type: "rectangle",
      width: input.width ?? defaultWidth,
      height: input.height ?? defaultHeight,
      rounded: input.rounded ?? true,
    });
  }

  if (input.type === "ellipse") {
    return EllipseElementSchema.parse({
      ...base,
      type: "ellipse",
      width: input.width ?? defaultWidth,
      height: input.height ?? defaultHeight,
    });
  }

  return DiamondElementSchema.parse({
    ...base,
    type: "diamond",
    width: input.width ?? Math.max(defaultWidth, 120),
    height: input.height ?? Math.max(defaultHeight, 84),
  });
}
