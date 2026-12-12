import { detectType, render as renderPele } from "pele";
import { type LayoutEdgeInput, type LayoutNodeInput, layoutDiagram } from "./layout";
import {
  type CanvasElement,
  createElement,
  estimateTextDimensions,
  type MermaidElement,
  newElementId,
  type Point,
  SKETCH_DEFAULTS,
} from "./schema";

/**
 * Extracts valid Mermaid diagram code from raw clipboard text,
 * unwrapping optional Markdown ```mermaid code fences.
 */
export function extractMermaidFromClipboard(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const fenceMatch = trimmed.match(/^```(?:mermaid)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i);
  const code = (fenceMatch ? fenceMatch[1]! : trimmed).trim();
  if (!code) return null;

  return detectType(code) !== null ? code : null;
}

export type MermaidParseResult =
  | { ok: true; elements: CanvasElement[]; direction: "LR" | "TB" }
  | { ok: false; error: string };

export type MermaidShapesResult =
  | {
      ok: true;
      elements: CanvasElement[];
      kind: "flowchart" | "sequence";
      direction?: "LR" | "TB";
    }
  | { ok: false; error: string };

/**
 * Remaps element IDs (and arrow bindings) when any generated ID collides
 * with an existing element on the board.
 */
export function dedupeElementIds(
  elements: readonly CanvasElement[],
  existingIds: ReadonlySet<string>,
): CanvasElement[] {
  const hasCollision = elements.some((el) => existingIds.has(el.id));
  if (!hasCollision) return [...elements];

  const suffix = newElementId("p").slice(2);
  const idMap = new Map<string, string>();
  for (const el of elements) {
    idMap.set(el.id, `${el.id}_${suffix}`);
  }

  return elements.map((el) => {
    const id = idMap.get(el.id) ?? el.id;
    if (el.type === "arrow") {
      return {
        ...el,
        id,
        startId: el.startId ? (idMap.get(el.startId) ?? el.startId) : undefined,
        endId: el.endId ? (idMap.get(el.endId) ?? el.endId) : undefined,
      };
    }
    return { ...el, id };
  });
}

interface ParsedNodeToken {
  id: string;
  label?: string;
  type?: "rectangle" | "ellipse" | "diamond";
}

function unquote(text: string): string {
  const trimmed = text.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseNodeToken(raw: string): ParsedNodeToken | null {
  const token = raw.trim();
  if (!token) return null;

  // Match shapes from most specific delimiters to simplest
  const patterns: Array<{
    regex: RegExp;
    type: "rectangle" | "ellipse" | "diamond";
  }> = [
    { regex: /^([A-Za-z0-9_.-]+)\(\(([\s\S]+)\)\)$/, type: "ellipse" },
    { regex: /^([A-Za-z0-9_.-]+)\(\[([\s\S]+)\]\)$/, type: "ellipse" },
    { regex: /^([A-Za-z0-9_.-]+)\[\[([\s\S]+)\]\]$/, type: "rectangle" },
    { regex: /^([A-Za-z0-9_.-]+)\[\(([\s\S]+)\)\]$/, type: "ellipse" },
    { regex: /^([A-Za-z0-9_.-]+)\{([\s\S]+)\}$/, type: "diamond" },
    { regex: /^([A-Za-z0-9_.-]+)\(([\s\S]+)\)$/, type: "rectangle" },
    { regex: /^([A-Za-z0-9_.-]+)\[([\s\S]+)\]$/, type: "rectangle" },
  ];

  for (const { regex, type } of patterns) {
    const m = token.match(regex);
    if (m) {
      return {
        id: m[1]!,
        label: unquote(m[2]!).replace(/<br\s*\/?>/gi, "\n"),
        type,
      };
    }
  }

  const bare = token.match(/^([A-Za-z0-9_.-]+)$/);
  if (bare) {
    return { id: bare[1]! };
  }
  return null;
}

interface ParsedEdgeMatch {
  left: string;
  arrow: string;
  label?: string;
  rest: string;
}

function matchNextEdge(line: string): ParsedEdgeMatch | null {
  // Supports -->, ---, -.->, ==>, -->|label|, -- label -->, -. label .->, == label ==>
  const edgeRegex =
    /^([\s\S]+?)\s+(?:(-->|---|-\.->|==>)(?:\|([^|]+)\|)?|--\s+([^->]+?)\s+(-->|---)|-\.\s+([^\.]+?)\s+\.->|==\s+([^=]+?)\s+==>)\s+([\s\S]+)$/;
  const m = line.match(edgeRegex);
  if (!m) return null;

  const left = m[1]!.trim();
  const arrow = m[2] ?? m[5] ?? (m[6] ? "-.->" : m[7] ? "==>" : "-->");
  const label = (m[3] ?? m[4] ?? m[6] ?? m[7])?.trim();
  const rest = m[8]!.trim();
  return { left, arrow, label: label ? unquote(label) : undefined, rest };
}

/**
 * Parses a Mermaid flowchart/graph into editable native zdraw elements.
 * Non-flowchart Mermaid diagrams (sequence, ER, gantt, etc.) return `{ ok: false }`
 * and should be rendered as a live `pele` Mermaid block instead.
 */
function parseMermaidFlowchart(
  code: string,
  options?: { origin?: { x: number; y: number }; style?: "sketch" | "crisp" },
): MermaidParseResult {
  const rawLines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("%%"));

  if (rawLines.length === 0) {
    return { ok: false, error: "Mermaid input is empty." };
  }

  const header = rawLines[0]!;
  const headerMatch = header.match(/^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i);
  if (!headerMatch) {
    return {
      ok: false,
      error:
        "Only Mermaid flowcharts/graphs can be converted to individual shapes. Insert as a Mermaid block to render any diagram type via Pele.",
    };
  }

  const rawDir = headerMatch[1]!.toUpperCase();
  const direction: "LR" | "TB" = rawDir === "LR" || rawDir === "RL" ? "LR" : "TB";
  const reverseEdges = rawDir === "RL" || rawDir === "BT";

  const nodesMap = new Map<string, LayoutNodeInput>();
  const edges: LayoutEdgeInput[] = [];
  const groupStack: string[] = [];

  function ensureNode(tok: ParsedNodeToken) {
    const existing = nodesMap.get(tok.id);
    const currentGroup = groupStack[groupStack.length - 1];
    if (!existing) {
      nodesMap.set(tok.id, {
        id: tok.id,
        label: tok.label ?? tok.id,
        type: tok.type ?? "rectangle",
        group: currentGroup,
        fill:
          tok.type === "diamond"
            ? "#FEF3C7"
            : tok.type === "ellipse"
              ? "#CCFBF1"
              : "#F1F5F9",
      });
    } else {
      if (tok.label) existing.label = tok.label;
      if (tok.type) existing.type = tok.type;
      if (!existing.group && currentGroup) existing.group = currentGroup;
    }
  }

  function parseGroupTokens(segment: string): ParsedNodeToken[] {
    return segment
      .split(/\s*&\s*/)
      .map(parseNodeToken)
      .filter((t): t is ParsedNodeToken => t !== null);
  }

  for (let i = 1; i < rawLines.length; i++) {
    const line = rawLines[i]!.replace(/;+$/, "").trim();
    if (!line) continue;

    if (/^(classDef|class|style|linkStyle|click)\b/i.test(line)) {
      continue;
    }

    if (/^direction\s+/i.test(line)) {
      continue;
    }

    const subMatch = line.match(/^subgraph\s+(?:[A-Za-z0-9_.-]+\s*\[([^\]]+)\]|(.+))$/i);
    if (subMatch) {
      const groupTitle = unquote((subMatch[1] ?? subMatch[2] ?? "Group").trim());
      groupStack.push(groupTitle);
      continue;
    }

    if (/^end$/i.test(line)) {
      groupStack.pop();
      continue;
    }

    // Handle chained edges like A --> B --> C
    let cursor = line;
    let matchedAnyEdge = false;
    while (true) {
      const edgeMatch = matchNextEdge(cursor);
      if (!edgeMatch) break;
      matchedAnyEdge = true;

      // Determine right-hand side up to next edge if chained
      const nextInRest = matchNextEdge(edgeMatch.rest);
      const rightSegment = nextInRest ? nextInRest.left : edgeMatch.rest;

      const leftTokens = parseGroupTokens(edgeMatch.left);
      const rightTokens = parseGroupTokens(rightSegment);
      for (const lt of leftTokens) ensureNode(lt);
      for (const rt of rightTokens) ensureNode(rt);

      const dashed = edgeMatch.arrow.includes(".");
      for (const lt of leftTokens) {
        for (const rt of rightTokens) {
          edges.push({
            from: reverseEdges ? rt.id : lt.id,
            to: reverseEdges ? lt.id : rt.id,
            label: edgeMatch.label,
            dashed,
          });
        }
      }

      if (!nextInRest) break;
      cursor = edgeMatch.rest;
    }

    if (!matchedAnyEdge) {
      for (const tok of parseGroupTokens(line)) {
        ensureNode(tok);
      }
    }
  }

  const nodes = Array.from(nodesMap.values());
  if (nodes.length === 0) {
    return { ok: false, error: "No flowchart nodes found in Mermaid input." };
  }

  const elements = layoutDiagram({
    nodes,
    edges,
    direction,
    origin: options?.origin ?? { x: 100, y: 100 },
    style: options?.style ?? "sketch",
  });

  return { ok: true, elements, direction };
}

interface SeqParticipant {
  id: string;
  label: string;
  isActor: boolean;
}

type SeqRow =
  | {
      kind: "message";
      from: string;
      to: string;
      label?: string;
      dashed: boolean;
      bidirectional: boolean;
    }
  | {
      kind: "note";
      placement: "left" | "right" | "over";
      targets: string[];
      text: string;
    }
  | {
      kind: "divider";
      label: string;
      blockDepth: number;
    };

interface SeqBlock {
  kind: string;
  label: string;
  startRow: number;
  endRow: number;
}

function normalizeMermaidLabel(text: string): string {
  return unquote(text).replace(/<br\s*\/?>/gi, "\n").trim();
}

/**
 * Parses a Mermaid sequenceDiagram into editable native zdraw shapes,
 * lifelines, message arrows, notes, and loop/alt frames.
 */
export function parseMermaidSequence(
  code: string,
  options?: { origin?: { x: number; y: number }; style?: "sketch" | "crisp" },
): MermaidShapesResult {
  const rawLines = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("%%"));

  if (rawLines.length === 0) {
    return { ok: false, error: "Mermaid input is empty." };
  }

  if (!/^sequenceDiagram\b/i.test(rawLines[0]!)) {
    return { ok: false, error: "Expected a Mermaid sequenceDiagram header." };
  }

  const participants: SeqParticipant[] = [];
  const participantIndex = new Map<string, number>();

  function ensureParticipant(id: string, label?: string, isActor = false): void {
    const existingIdx = participantIndex.get(id);
    if (existingIdx === undefined) {
      participantIndex.set(id, participants.length);
      participants.push({
        id,
        label: label ?? id,
        isActor,
      });
    } else {
      const p = participants[existingIdx]!;
      if (label) p.label = label;
      if (isActor) p.isActor = true;
    }
  }

  const rows: SeqRow[] = [];
  const blockStack: Array<{ kind: string; label: string; startRow: number }> = [];
  const closedBlocks: SeqBlock[] = [];

  for (let i = 1; i < rawLines.length; i++) {
    const line = rawLines[i]!.replace(/;+$/, "").trim();
    if (!line) continue;

    if (/^(autonumber|title\b|activate\b|deactivate\b)/i.test(line)) {
      continue;
    }

    const partMatch = line.match(
      /^(participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i,
    );
    if (partMatch) {
      const isActor = partMatch[1]!.toLowerCase() === "actor";
      const id = partMatch[2]!;
      const label = partMatch[3] ? normalizeMermaidLabel(partMatch[3]) : id;
      ensureParticipant(id, label, isActor);
      continue;
    }

    const blockStart = line.match(/^(loop|alt|opt|par|critical|break|rect)\b(.*)$/i);
    if (blockStart) {
      blockStack.push({
        kind: blockStart[1]!.toLowerCase(),
        label: normalizeMermaidLabel(blockStart[2] ?? ""),
        startRow: rows.length,
      });
      continue;
    }

    const dividerMatch = line.match(/^(else|and)\b(.*)$/i);
    if (dividerMatch) {
      const rawLabel = normalizeMermaidLabel(dividerMatch[2] ?? "");
      rows.push({
        kind: "divider",
        label: rawLabel || dividerMatch[1]!.toLowerCase(),
        blockDepth: blockStack.length,
      });
      continue;
    }

    if (/^end$/i.test(line)) {
      const popped = blockStack.pop();
      if (popped && rows.length > popped.startRow) {
        closedBlocks.push({
          kind: popped.kind,
          label: popped.label,
          startRow: popped.startRow,
          endRow: rows.length - 1,
        });
      }
      continue;
    }

    const noteMatch = line.match(
      /^Note\s+(left of|right of|over)\s+([A-Za-z0-9_.,\s-]+?)\s*:\s*(.+)$/i,
    );
    if (noteMatch) {
      const placementRaw = noteMatch[1]!.toLowerCase();
      const placement: "left" | "right" | "over" = placementRaw.startsWith("left")
        ? "left"
        : placementRaw.startsWith("right")
          ? "right"
          : "over";
      const targets = noteMatch[2]!
        .split(",")
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
      for (const t of targets) ensureParticipant(t);
      if (targets.length > 0) {
        rows.push({
          kind: "note",
          placement,
          targets,
          text: normalizeMermaidLabel(noteMatch[3]!),
        });
      }
      continue;
    }

    const msgWithLabel = line.match(
      /^([A-Za-z0-9_.]+(?:-[A-Za-z0-9_.]+)*)\s*(<<-->>|<<->>|-->>|-->|--x|--\)|->>|->|-x|-\))([+-])?\s*([A-Za-z0-9_.]+(?:-[A-Za-z0-9_.]+)*)\s*:\s*(.*)$/,
    );
    if (msgWithLabel) {
      const from = msgWithLabel[1]!;
      const arrow = msgWithLabel[2]!;
      const to = msgWithLabel[4]!;
      const label = normalizeMermaidLabel(msgWithLabel[5]!);
      ensureParticipant(from);
      ensureParticipant(to);
      rows.push({
        kind: "message",
        from,
        to,
        label: label || undefined,
        dashed: arrow.startsWith("--") || arrow === "<<-->>",
        bidirectional: arrow.startsWith("<<"),
      });
      continue;
    }

    const msgBare = line.match(
      /^([A-Za-z0-9_.]+(?:-[A-Za-z0-9_.]+)*)\s*(<<-->>|<<->>|-->>|-->|--x|--\)|->>|->|-x|-\))([+-])?\s*([A-Za-z0-9_.]+(?:-[A-Za-z0-9_.]+)*)$/,
    );
    if (msgBare) {
      const from = msgBare[1]!;
      const arrow = msgBare[2]!;
      const to = msgBare[4]!;
      ensureParticipant(from);
      ensureParticipant(to);
      rows.push({
        kind: "message",
        from,
        to,
        dashed: arrow.startsWith("--") || arrow === "<<-->>",
        bidirectional: arrow.startsWith("<<"),
      });
    }
  }

  if (participants.length === 0) {
    return { ok: false, error: "No participants found in sequence diagram." };
  }

  const style = options?.style ?? "sketch";
  const origin = options?.origin ?? { x: 100, y: 100 };
  const roughness = style === "crisp" ? 0 : SKETCH_DEFAULTS.roughness;
  const fontFamily = style === "crisp" ? "sans" : SKETCH_DEFAULTS.fontFamily;
  const fillStyle = style === "crisp" ? "solid" : SKETCH_DEFAULTS.fillStyle;

  const boxSizes = participants.map((p) => {
    const { width: tw, height: th } = estimateTextDimensions(p.label, 16, fontFamily);
    return {
      width: Math.max(128, tw + 36),
      height: Math.max(52, th + 24),
    };
  });
  const maxBoxH = Math.max(...boxSizes.map((s) => s.height));

  // Horizontal center-to-center spacing between adjacent participants
  const gaps: number[] = [];
  for (let i = 0; i < participants.length - 1; i++) {
    gaps.push((boxSizes[i]!.width + boxSizes[i + 1]!.width) / 2 + 56);
  }

  for (const row of rows) {
    if (row.kind !== "message") continue;
    const fromIdx = participantIndex.get(row.from)!;
    const toIdx = participantIndex.get(row.to)!;
    if (fromIdx === toIdx) continue;
    const lo = Math.min(fromIdx, toIdx);
    const hi = Math.max(fromIdx, toIdx);
    const labelW = row.label ? estimateTextDimensions(row.label, 13, fontFamily).width : 0;
    const neededSpan = Math.max(160, labelW + 64);
    let currentSpan = 0;
    for (let k = lo; k < hi; k++) currentSpan += gaps[k]!;
    if (currentSpan < neededSpan) {
      const extra = (neededSpan - currentSpan) / (hi - lo);
      for (let k = lo; k < hi; k++) gaps[k]! += extra;
    }
  }

  const centerX: number[] = [origin.x + boxSizes[0]!.width / 2];
  for (let i = 1; i < participants.length; i++) {
    centerX.push(Math.round(centerX[i - 1]! + gaps[i - 1]!));
  }

  // Vertical layout for messages, notes, dividers, and control block padding
  const blockStartsAt = new Map<number, number>();
  const blockEndsAt = new Map<number, number>();
  for (const b of closedBlocks) {
    blockStartsAt.set(b.startRow, (blockStartsAt.get(b.startRow) ?? 0) + 1);
    blockEndsAt.set(b.endRow, (blockEndsAt.get(b.endRow) ?? 0) + 1);
  }

  const noteSizes = new Map<number, { width: number; height: number }>();
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    if (row.kind !== "note") continue;
    const measured = estimateTextDimensions(row.text, 13, fontFamily);
    noteSizes.set(r, {
      width: Math.max(120, measured.width + 26),
      height: Math.max(38, measured.height + 16),
    });
  }

  const rowTopY: number[] = [];
  const rowBottomY: number[] = [];
  let cursorY = origin.y + maxBoxH + 56;

  for (let r = 0; r < rows.length; r++) {
    const starts = blockStartsAt.get(r) ?? 0;
    if (starts > 0) cursorY += 28 * starts;

    rowTopY[r] = cursorY;
    const row = rows[r]!;
    if (row.kind === "message") {
      cursorY += row.from === row.to ? 84 : 64;
    } else if (row.kind === "note") {
      const nh = noteSizes.get(r)!.height;
      cursorY += Math.max(64, nh + 28);
    } else {
      cursorY += 40;
    }
    rowBottomY[r] = cursorY;

    const ends = blockEndsAt.get(r) ?? 0;
    if (ends > 0) cursorY += 22 * ends;
  }

  const bottomBoxY = Math.max(cursorY + 24, origin.y + maxBoxH + 120);
  const result: CanvasElement[] = [];

  // 1. Block frames (loop, alt, opt, etc.)
  for (let bIdx = 0; bIdx < closedBlocks.length; bIdx++) {
    const block = closedBlocks[bIdx]!;
    let loIdx = participants.length - 1;
    let hiIdx = 0;
    let hasSelfOnHi = false;

    for (let r = block.startRow; r <= block.endRow; r++) {
      const row = rows[r]!;
      if (row.kind === "message") {
        const fi = participantIndex.get(row.from)!;
        const ti = participantIndex.get(row.to)!;
        loIdx = Math.min(loIdx, fi, ti);
        hiIdx = Math.max(hiIdx, fi, ti);
        if (fi === ti && fi === hiIdx) hasSelfOnHi = true;
      } else if (row.kind === "note") {
        for (const t of row.targets) {
          const idx = participantIndex.get(t);
          if (idx !== undefined) {
            loIdx = Math.min(loIdx, idx);
            hiIdx = Math.max(hiIdx, idx);
          }
        }
      }
    }

    if (loIdx > hiIdx) {
      loIdx = 0;
      hiIdx = participants.length - 1;
    }

    const leftBound = centerX[loIdx]! - Math.max(48, boxSizes[loIdx]!.width / 2 + 12);
    const rightBound =
      centerX[hiIdx]! + Math.max(48, boxSizes[hiIdx]!.width / 2 + 12) + (hasSelfOnHi ? 54 : 0);
    const fy = Math.round(rowTopY[block.startRow]! - 34);
    const fh = Math.round(rowBottomY[block.endRow]! - 12 - fy);
    const frameLabel = block.label ? `${block.kind}: ${block.label}` : block.kind;

    result.push(
      createElement({
        id: `seq_frame_${bIdx}`,
        type: "frame",
        x: Math.round(leftBound),
        y: fy,
        width: Math.max(140, Math.round(rightBound - leftBound)),
        height: Math.max(70, fh),
        label: frameLabel,
        roughness: style === "crisp" ? 0 : SKETCH_DEFAULTS.frameRoughness,
        fontFamily,
        zIndex: -10,
      }),
    );
  }

  // 2. Top & bottom participant boxes + lifelines
  for (let i = 0; i < participants.length; i++) {
    const p = participants[i]!;
    const size = boxSizes[i]!;
    const cx = centerX[i]!;
    const boxX = Math.round(cx - size.width / 2);
    const topY = Math.round(origin.y + (maxBoxH - size.height) / 2);
    const botY = Math.round(bottomBoxY + (maxBoxH - size.height) / 2);
    const shapeType = p.isActor ? "ellipse" : "rectangle";
    const fill = p.isActor ? "#DBEAFE" : "#F1F5F9";
    const topId = `seq_${p.id}_top`;
    const botId = `seq_${p.id}_bot`;

    result.push(
      createElement({
        id: topId,
        type: shapeType,
        x: boxX,
        y: topY,
        width: size.width,
        height: size.height,
        label: p.label,
        stroke: "#0F172A",
        fill,
        fillStyle,
        roughness,
        fontSize: 16,
        fontFamily,
        zIndex: 5,
      }),
      createElement({
        id: botId,
        type: shapeType,
        x: boxX,
        y: botY,
        width: size.width,
        height: size.height,
        label: p.label,
        stroke: "#0F172A",
        fill,
        fillStyle,
        roughness,
        fontSize: 16,
        fontFamily,
        zIndex: 5,
      }),
      createElement({
        id: `seq_${p.id}_life`,
        type: "arrow",
        x: cx,
        y: topY + size.height,
        points: [
          [0, 0],
          [0, botY - (topY + size.height)],
        ],
        startId: topId,
        endId: botId,
        startArrow: "none",
        endArrow: "none",
        dashed: true,
        stroke: "#94A3B8",
        strokeWidth: 1.5,
        roughness: style === "crisp" ? 0 : 0.8,
        fontFamily,
        zIndex: 0,
      }),
    );
  }

  // 3. Messages, self-messages, notes, and dividers
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    const y = rowTopY[r]!;

    if (row.kind === "message") {
      const fromX = centerX[participantIndex.get(row.from)!]!;
      const toX = centerX[participantIndex.get(row.to)!]!;

      if (row.from === row.to) {
        const loopPts: Point[] = [
          [0, 0],
          [68, 0],
          [68, 36],
          [0, 36],
        ];
        result.push(
          createElement({
            id: `seq_msg_${r}`,
            type: "arrow",
            x: fromX,
            y,
            points: loopPts,
            startArrow: "none",
            endArrow: "arrow",
            dashed: row.dashed,
            label: row.label,
            stroke: "#475569",
            roughness,
            fontFamily,
            zIndex: 15,
          }),
        );
      } else {
        result.push(
          createElement({
            id: `seq_msg_${r}`,
            type: "arrow",
            x: fromX,
            y,
            points: [
              [0, 0],
              [toX - fromX, 0],
            ],
            startArrow: row.bidirectional ? "arrow" : "none",
            endArrow: "arrow",
            dashed: row.dashed,
            label: row.label,
            stroke: "#475569",
            roughness,
            fontFamily,
            zIndex: 15,
          }),
        );
      }
      continue;
    }

    if (row.kind === "note") {
      const size = noteSizes.get(r)!;
      const indices = row.targets
        .map((t) => participantIndex.get(t))
        .filter((idx): idx is number => idx !== undefined);
      const minX = Math.min(...indices.map((i) => centerX[i]!));
      const maxX = Math.max(...indices.map((i) => centerX[i]!));

      let nx = Math.round((minX + maxX) / 2 - size.width / 2);
      if (row.placement === "left") {
        nx = Math.round(minX - size.width - 16);
      } else if (row.placement === "right") {
        nx = Math.round(maxX + 16);
      }

      result.push(
        createElement({
          id: `seq_note_${r}`,
          type: "rectangle",
          x: nx,
          y: Math.round(y - 12),
          width: size.width,
          height: size.height,
          label: row.text,
          stroke: "#D97706",
          fill: "#FEF3C7",
          fillStyle,
          roughness,
          fontSize: 13,
          fontFamily,
          zIndex: 12,
        }),
      );
      continue;
    }

    // Divider (else / and)
    const leftX = centerX[0]! - 24;
    const rightX = centerX[centerX.length - 1]! + 24;
    result.push(
      createElement({
        id: `seq_div_${r}`,
        type: "arrow",
        x: leftX,
        y,
        points: [
          [0, 0],
          [Math.max(120, rightX - leftX), 0],
        ],
        startArrow: "none",
        endArrow: "none",
        dashed: true,
        label: `[${row.label}]`,
        stroke: "#94A3B8",
        strokeWidth: 1.5,
        roughness: style === "crisp" ? 0 : 0.8,
        fontFamily,
        zIndex: 12,
      }),
    );
  }

  return { ok: true, elements: result, kind: "sequence" };
}

/**
 * Converts supported Mermaid diagrams (flowcharts and sequence diagrams)
 * into native editable zdraw canvas elements.
 */
export function parseMermaidToShapes(
  code: string,
  options?: { origin?: { x: number; y: number }; style?: "sketch" | "crisp" },
): MermaidShapesResult {
  const firstLine = code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith("%%"));

  if (!firstLine) {
    return { ok: false, error: "Mermaid input is empty." };
  }

  if (/^(?:flowchart|graph)\s+/i.test(firstLine)) {
    const flow = parseMermaidFlowchart(code, options);
    if (!flow.ok) return flow;
    return { ok: true, elements: flow.elements, kind: "flowchart", direction: flow.direction };
  }

  if (/^sequenceDiagram\b/i.test(firstLine)) {
    return parseMermaidSequence(code, options);
  }

  return {
    ok: false,
    error:
      "Only Mermaid flowcharts and sequence diagrams can be converted to individual shapes. Insert as a Mermaid block to render other diagram types via Pele.",
  };
}

export type MermaidImportResult =
  | { ok: true; mode: "shapes"; kind: "flowchart" | "sequence"; elements: CanvasElement[] }
  | { ok: true; mode: "block"; elements: [MermaidElement] }
  | { ok: false; error: string };

/**
 * Single authoritative pipeline for importing Mermaid diagrams onto a board
 * (used by MCP, REST API, and UI), validating Pele syntax and deduplicating IDs.
 */
export function buildMermaidImportElements(
  code: string,
  options: {
    mode: "shapes" | "block";
    origin?: { x: number; y: number };
    style?: "sketch" | "crisp";
    existingIds?: ReadonlySet<string>;
  },
): MermaidImportResult {
  if (options.mode === "shapes") {
    const parsed = parseMermaidToShapes(code, {
      origin: options.origin,
      style: options.style,
    });
    if (!parsed.ok) return parsed;
    const elements =
      options.existingIds && options.existingIds.size > 0
        ? dedupeElementIds(parsed.elements, options.existingIds)
        : parsed.elements;
    return { ok: true, mode: "shapes", kind: parsed.kind, elements };
  }

  let width = 480;
  let height = 320;
  try {
    const rendered = renderPele(code);
    width = Math.max(240, Math.ceil(rendered.width) + 24);
    height = Math.max(160, Math.ceil(rendered.height) + 24);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid Mermaid syntax: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  let block = createElement({
    type: "mermaid",
    x: options.origin?.x ?? 100,
    y: options.origin?.y ?? 100,
    width,
    height,
    code,
  }) as MermaidElement;

  if (options.existingIds && options.existingIds.has(block.id)) {
    block = dedupeElementIds([block], options.existingIds)[0] as MermaidElement;
  }

  return { ok: true, mode: "block", elements: [block] };
}
