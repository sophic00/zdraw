import {
  type ArrowRouting,
  type CanvasElement,
  createElement,
  estimateTextDimensions,
  type FontFamily,
  SKETCH_DEFAULTS,
} from "./schema";

export interface LayoutNodeInput {
  id: string;
  label: string;
  type?: "rectangle" | "ellipse" | "diamond";
  group?: string;
  stroke?: string;
  fill?: string;
}

export interface LayoutEdgeInput {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
  routing?: ArrowRouting;
}

export interface LayoutDiagramInput {
  nodes: LayoutNodeInput[];
  edges: LayoutEdgeInput[];
  direction?: "LR" | "TB";
  origin?: { x: number; y: number };
  style?: "sketch" | "crisp";
}

function measureNodeSize(node: LayoutNodeInput, fontFamily: FontFamily = "hand"): { width: number; height: number } {
  const { width: tw, height: th } = estimateTextDimensions(node.label, 16, fontFamily);
  const shape = node.type ?? "rectangle";
  if (shape === "diamond") {
    return {
      width: Math.max(150, tw + 68),
      height: Math.max(92, th + 48),
    };
  }
  if (shape === "ellipse") {
    return {
      width: Math.max(148, tw + 48),
      height: Math.max(66, th + 30),
    };
  }
  return {
    width: Math.max(148, tw + 40),
    height: Math.max(58, th + 26),
  };
}

/**
 * Computes a clean layered DAG layout with automatic node sizing,
 * cycle-safe topological layering, barycenter crossing reduction,
 * optional group frames, and bound arrows.
 */
export function layoutDiagram(input: LayoutDiagramInput): CanvasElement[] {
  const {
    nodes,
    edges,
    direction = "LR",
    origin = { x: 100, y: 100 },
    style = "sketch",
  } = input;

  if (nodes.length === 0) return [];

  const roughness = style === "crisp" ? 0 : SKETCH_DEFAULTS.roughness;
  const fontFamily = style === "crisp" ? "sans" : SKETCH_DEFAULTS.fontFamily;
  const fillStyle = style === "crisp" ? "solid" : SKETCH_DEFAULTS.fillStyle;
  const nodeMap = new Map<string, LayoutNodeInput>();
  for (const n of nodes) {
    nodeMap.set(n.id, n);
  }

  // Filter edges whose endpoints exist
  const validEdges = edges.filter((e) => nodeMap.has(e.from) && nodeMap.has(e.to));

  // Build adjacency for cycle detection (DFS) so cyclic diagrams never loop
  const adj = new Map<string, string[]>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of validEdges) {
    if (e.from !== e.to) {
      adj.get(e.from)!.push(e.to);
    }
  }

  const visitState = new Map<string, 0 | 1 | 2>(); // 0 unvisited, 1 visiting, 2 done
  const dagEdges: Array<{ from: string; to: string }> = [];

  function dfs(u: string) {
    visitState.set(u, 1);
    for (const v of adj.get(u) ?? []) {
      const st = visitState.get(v) ?? 0;
      if (st === 1) {
        // Back-edge: skip for ranking
        continue;
      }
      dagEdges.push({ from: u, to: v });
      if (st === 0) {
        dfs(v);
      }
    }
    visitState.set(u, 2);
  }

  for (const n of nodes) {
    if ((visitState.get(n.id) ?? 0) === 0) {
      dfs(n.id);
    }
  }

  // Longest-path layering on DAG
  const inDegree = new Map<string, number>();
  const dagOut = new Map<string, string[]>();
  const dagIn = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    dagOut.set(n.id, []);
    dagIn.set(n.id, []);
  }
  for (const e of dagEdges) {
    dagOut.get(e.from)!.push(e.to);
    dagIn.get(e.to)!.push(e.from);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  const rank = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    rank.set(n.id, 0);
    if ((inDegree.get(n.id) ?? 0) === 0) {
      queue.push(n.id);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const u = queue[head++]!;
    const uRank = rank.get(u) ?? 0;
    for (const v of dagOut.get(u) ?? []) {
      if ((rank.get(v) ?? 0) < uRank + 1) {
        rank.set(v, uRank + 1);
      }
      const nextIn = (inDegree.get(v) ?? 1) - 1;
      inDegree.set(v, nextIn);
      if (nextIn === 0) {
        queue.push(v);
      }
    }
  }

  // Group nodes by rank
  let maxRank = 0;
  for (const r of rank.values()) {
    if (r > maxRank) maxRank = r;
  }

  const layers: LayoutNodeInput[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const n of nodes) {
    layers[rank.get(n.id) ?? 0]!.push(n);
  }

  // Simple barycenter ordering pass (2 sweeps) to reduce edge crossings
  const orderInLayer = new Map<string, number>();
  for (const layer of layers) {
    layer.forEach((n, idx) => orderInLayer.set(n.id, idx));
  }

  for (let sweep = 0; sweep < 2; sweep++) {
    for (let r = 1; r < layers.length; r++) {
      const layer = layers[r]!;
      layer.sort((a, b) => {
        const predsA = dagIn.get(a.id) ?? [];
        const predsB = dagIn.get(b.id) ?? [];
        const avgA =
          predsA.length > 0
            ? predsA.reduce((sum, p) => sum + (orderInLayer.get(p) ?? 0), 0) / predsA.length
            : orderInLayer.get(a.id) ?? 0;
        const avgB =
          predsB.length > 0
            ? predsB.reduce((sum, p) => sum + (orderInLayer.get(p) ?? 0), 0) / predsB.length
            : orderInLayer.get(b.id) ?? 0;
        return avgA - avgB;
      });
      layer.forEach((n, idx) => orderInLayer.set(n.id, idx));
    }
  }

  // Measure sizes
  const sizes = new Map<string, { width: number; height: number }>();
  for (const n of nodes) {
    sizes.set(n.id, measureNodeSize(n, fontFamily));
  }

  const layerGap = direction === "LR" ? 124 : 92;
  const siblingGap = direction === "LR" ? 48 : 56;

  // Compute primary-axis depth per layer and secondary-axis span
  const layerPrimarySize = layers.map((layer) =>
    layer.reduce((max, n) => {
      const s = sizes.get(n.id)!;
      return Math.max(max, direction === "LR" ? s.width : s.height);
    }, 0),
  );

  const layerSecondaryTotal = layers.map((layer) => {
    if (layer.length === 0) return 0;
    const sum = layer.reduce((acc, n) => {
      const s = sizes.get(n.id)!;
      return acc + (direction === "LR" ? s.height : s.width);
    }, 0);
    return sum + siblingGap * (layer.length - 1);
  });

  const maxSecondary = Math.max(...layerSecondaryTotal, 0);

  const positions = new Map<string, { x: number; y: number; width: number; height: number }>();
  let primaryCursor = direction === "LR" ? origin.x : origin.y;

  for (let r = 0; r < layers.length; r++) {
    const layer = layers[r]!;
    const pSize = layerPrimarySize[r] ?? 0;
    const secTotal = layerSecondaryTotal[r] ?? 0;
    let secondaryCursor =
      (direction === "LR" ? origin.y : origin.x) + (maxSecondary - secTotal) / 2;

    for (const n of layer) {
      const s = sizes.get(n.id)!;
      if (direction === "LR") {
        const x = Math.round(primaryCursor + (pSize - s.width) / 2);
        const y = Math.round(secondaryCursor);
        positions.set(n.id, { x, y, width: s.width, height: s.height });
        secondaryCursor += s.height + siblingGap;
      } else {
        const x = Math.round(secondaryCursor);
        const y = Math.round(primaryCursor + (pSize - s.height) / 2);
        positions.set(n.id, { x, y, width: s.width, height: s.height });
        secondaryCursor += s.width + siblingGap;
      }
    }
    primaryCursor += pSize + layerGap;
  }

  const result: CanvasElement[] = [];

  // Group frames behind nodes
  const groups = new Map<string, LayoutNodeInput[]>();
  for (const n of nodes) {
    if (!n.group) continue;
    const list = groups.get(n.group) ?? [];
    list.push(n);
    groups.set(n.group, list);
  }

  let frameIndex = 0;
  for (const [groupName, members] of groups.entries()) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const m of members) {
      const pos = positions.get(m.id);
      if (!pos) continue;
      if (pos.x < minX) minX = pos.x;
      if (pos.y < minY) minY = pos.y;
      if (pos.x + pos.width > maxX) maxX = pos.x + pos.width;
      if (pos.y + pos.height > maxY) maxY = pos.y + pos.height;
    }
    if (!Number.isFinite(minX)) continue;
    const padX = 28;
    const padTop = 44;
    const padBottom = 26;
    const safeId = `frame_${groupName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_${frameIndex++}`;
    result.push(
      createElement({
        id: safeId,
        type: "frame",
        x: Math.round(minX - padX),
        y: Math.round(minY - padTop),
        width: Math.round(maxX - minX + padX * 2),
        height: Math.round(maxY - minY + padTop + padBottom),
        label: groupName,
        roughness: style === "crisp" ? 0 : SKETCH_DEFAULTS.frameRoughness,
        fontFamily,
        zIndex: -10,
      }),
    );
  }

  // Shape nodes
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    const pos = positions.get(n.id)!;
    result.push(
      createElement({
        id: n.id,
        type: n.type ?? "rectangle",
        x: pos.x,
        y: pos.y,
        width: pos.width,
        height: pos.height,
        label: n.label,
        stroke: n.stroke ?? "#0F172A",
        fill: n.fill ?? "#F1F5F9",
        fillStyle,
        roughness,
        fontSize: 16,
        fontFamily,
        zIndex: i + 1,
      }),
    );
  }

  // Bound arrows
  for (let i = 0; i < validEdges.length; i++) {
    const e = validEdges[i]!;
    const fromPos = positions.get(e.from)!;
    const toPos = positions.get(e.to)!;
    const sx = fromPos.x + fromPos.width / 2;
    const sy = fromPos.y + fromPos.height / 2;
    const tx = toPos.x + toPos.width / 2;
    const ty = toPos.y + toPos.height / 2;
    result.push(
      createElement({
        id: `edge_${e.from}_${e.to}_${i}`,
        type: "arrow",
        x: sx,
        y: sy,
        points: [
          [0, 0],
          [tx - sx, ty - sy],
        ],
        startId: e.from,
        endId: e.to,
        label: e.label,
        dashed: e.dashed ?? false,
        routing: e.routing ?? "straight",
        stroke: "#475569",
        roughness,
        fontFamily,
        zIndex: nodes.length + i + 1,
      }),
    );
  }

  return result;
}
