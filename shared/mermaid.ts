import { detectType } from "pele";
import { type LayoutEdgeInput, type LayoutNodeInput, layoutDiagram } from "./layout";
import type { CanvasElement } from "./schema";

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
export function parseMermaidFlowchart(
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
