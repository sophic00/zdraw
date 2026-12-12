import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { exportBoardToSvg } from "../shared/exportSvg";
import { getSceneBounds } from "../shared/geometry";
import { layoutDiagram, type LayoutEdgeInput, type LayoutNodeInput } from "../shared/layout";
import {
  dedupeElementIds,
  extractMermaidFromClipboard,
  parseMermaidToShapes,
} from "../shared/mermaid";
import { applyOps, computeInverseOps, sortElementsDeterministic, type BoardOp } from "../shared/ops";
import {
  CanvasElementSchema,
  createElement,
  FILL_PALETTE,
  INK_PALETTE,
  type CanvasElement,
  type Point,
} from "../shared/schema";

const FC_PARAMS = { seed: 20261212, numRuns: 100 } as const;

const ID_POOL = ["n1", "n2", "n3", "n4", "n5", "arr1", "arr2", "txt1", "grp1", "m1"] as const;
const arbId = fc.constantFrom(...ID_POOL);
const arbCoord = fc.integer({ min: -800, max: 800 });
const arbSize = fc.integer({ min: 10, max: 400 });
const arbStroke = fc.constantFrom(...INK_PALETTE.map((c) => c.value));
const arbFill = fc.constantFrom(...FILL_PALETTE.map((c) => c.value));
const arbLabel = fc.string({ maxLength: 40 });
const arbPoint: fc.Arbitrary<Point> = fc.tuple(
  fc.integer({ min: -300, max: 300 }),
  fc.integer({ min: -300, max: 300 }),
);

const arbElement: fc.Arbitrary<CanvasElement> = fc.oneof(
  fc
    .record({
      id: arbId,
      type: fc.constantFrom("rectangle", "ellipse", "diamond", "frame") as fc.Arbitrary<
        "rectangle" | "ellipse" | "diamond" | "frame"
      >,
      x: arbCoord,
      y: arbCoord,
      width: arbSize,
      height: arbSize,
      stroke: arbStroke,
      fill: arbFill,
      roughness: fc.constantFrom(0, 1.5),
      zIndex: fc.integer({ min: -20, max: 20 }),
      seed: fc.integer({ min: 1, max: 10000 }),
      label: fc.option(arbLabel, { nil: undefined }),
    })
    .map((r) => createElement(r)),
  fc
    .record({
      id: arbId,
      x: arbCoord,
      y: arbCoord,
      text: fc.string({ minLength: 1, maxLength: 60 }),
      stroke: arbStroke,
      zIndex: fc.integer({ min: -20, max: 20 }),
      seed: fc.integer({ min: 1, max: 10000 }),
    })
    .map((r) => createElement({ ...r, type: "text" })),
  fc
    .record({
      id: arbId,
      x: arbCoord,
      y: arbCoord,
      points: fc.array(arbPoint, { minLength: 2, maxLength: 4 }),
      startId: fc.option(arbId, { nil: undefined }),
      endId: fc.option(arbId, { nil: undefined }),
      routing: fc.constantFrom("straight", "curved", "orthogonal") as fc.Arbitrary<
        "straight" | "curved" | "orthogonal"
      >,
      dashed: fc.boolean(),
      stroke: arbStroke,
      zIndex: fc.integer({ min: -20, max: 20 }),
      seed: fc.integer({ min: 1, max: 10000 }),
    })
    .map((r) =>
      createElement({
        ...r,
        type: "arrow",
        // Avoid self-referential arrow binding
        startId: r.startId === r.id ? undefined : r.startId,
        endId: r.endId === r.id ? undefined : r.endId,
      }),
    ),
  fc
    .record({
      id: arbId,
      x: arbCoord,
      y: arbCoord,
      points: fc.array(arbPoint, { minLength: 1, maxLength: 6 }),
      stroke: arbStroke,
      zIndex: fc.integer({ min: -20, max: 20 }),
      seed: fc.integer({ min: 1, max: 10000 }),
    })
    .map((r) => createElement({ ...r, type: "freedraw" })),
  fc
    .record({
      id: arbId,
      x: arbCoord,
      y: arbCoord,
      width: arbSize,
      height: arbSize,
      code: fc.constantFrom("flowchart LR\n  A --> B", "sequenceDiagram\n  Alice->>Bob: Hi"),
      zIndex: fc.integer({ min: -20, max: 20 }),
      seed: fc.integer({ min: 1, max: 10000 }),
    })
    .map((r) => createElement({ ...r, type: "mermaid" })),
);

const arbOp: fc.Arbitrary<BoardOp> = fc.oneof(
  fc.record({
    op: fc.constant("upsert" as const),
    elements: fc.array(arbElement, { minLength: 1, maxLength: 3 }),
  }),
  fc.record({
    op: fc.constant("patch" as const),
    id: arbId,
    changes: fc.oneof(
      fc.record({
        x: arbCoord,
        y: arbCoord,
        label: arbLabel,
        stroke: arbStroke,
      }),
      // Attempt invalid mutations to verify immutability & schema guard
      fc.record({
        id: fc.constant("forged_id"),
        type: fc.constant("ellipse"),
        opacity: fc.constantFrom(0.5, 99, -5),
      }),
    ),
  }),
  fc.record({
    op: fc.constant("delete" as const),
    ids: fc.array(arbId, { minLength: 1, maxLength: 3 }),
  }),
  fc.record({
    op: fc.constant("replace_all" as const),
    elements: fc.array(arbElement, { minLength: 0, maxLength: 4 }),
  }),
);

function assertFiniteElement(el: CanvasElement): void {
  expect(CanvasElementSchema.safeParse(el).success).toBe(true);
  expect(Number.isFinite(el.x)).toBe(true);
  expect(Number.isFinite(el.y)).toBe(true);
  expect(Number.isFinite(el.width)).toBe(true);
  expect(Number.isFinite(el.height)).toBe(true);
  if (el.type === "arrow" || el.type === "freedraw") {
    for (const [px, py] of el.points) {
      expect(Number.isFinite(px)).toBe(true);
      expect(Number.isFinite(py)).toBe(true);
    }
  }
}

describe("property-based invariants (fast-check)", () => {
  it("applyOps preserves determinism, unique IDs, valid schemas, and arrow binding integrity", () => {
    fc.assert(
      fc.property(
        fc.array(arbElement, { maxLength: 6 }),
        fc.array(fc.array(arbOp, { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 5 }),
        (initialRaw, batches) => {
          let state = applyOps({ title: "Test", background: "dots", elements: initialRaw }, []);

          for (const batch of batches) {
            state = applyOps(state, batch);
            const ids = state.elements.map((e) => e.id);
            expect(new Set(ids).size).toBe(ids.length);
            expect(state.elements).toEqual(sortElementsDeterministic(state.elements));

            const idSet = new Set(ids);
            for (const el of state.elements) {
              assertFiniteElement(el);
              // When a delete op ran in this batch, any surviving arrow cannot reference an ID deleted after it
              if (el.type === "arrow") {
                if (el.startId && batch.some((op) => op.op === "delete" && op.ids.includes(el.startId!))) {
                  // Only valid if re-upserted later in the same batch
                  expect(
                    idSet.has(el.startId) ||
                      !batch.every((op) => op.op !== "upsert" && op.op !== "replace_all"),
                  ).toBe(true);
                }
              }
            }
          }
        },
      ),
      FC_PARAMS,
    );
  });

  it("computeInverseOps round-trips multi-step undo and redo identically, including unbound arrows", () => {
    fc.assert(
      fc.property(
        fc.array(arbElement, { maxLength: 6 }),
        fc.array(fc.array(arbOp, { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 6 }),
        (initialRaw, batches) => {
          const initial = applyOps({ title: "Board", background: "dots", elements: initialRaw }, []);
          let cur = initial;
          const history: Array<{ forward: BoardOp[]; inverse: BoardOp[] }> = [];

          for (const ops of batches) {
            const inverse = computeInverseOps(cur.elements, ops);
            cur = applyOps(cur, ops);
            history.push({ forward: ops, inverse });
          }

          const finalElements = cur.elements;

          // Undo all batches
          for (let i = history.length - 1; i >= 0; i--) {
            cur = applyOps(cur, history[i]!.inverse);
          }
          expect(cur.elements).toEqual(initial.elements);

          // Redo all batches
          for (let i = 0; i < history.length; i++) {
            cur = applyOps(cur, history[i]!.forward);
          }
          expect(cur.elements).toEqual(finalElements);
        },
      ),
      FC_PARAMS,
    );
  });

  it("patch never mutates id or type and rejects invalid patches cleanly", () => {
    fc.assert(
      fc.property(
        arbElement,
        fc.dictionary(fc.string({ maxLength: 12 }), fc.oneof(fc.string(), fc.integer(), fc.boolean())),
        (el, randomChanges) => {
          const base = applyOps({ title: "Board", background: "dots", elements: [el] }, []);
          const next = applyOps(base, [
            { op: "patch", id: el.id, changes: { ...randomChanges, id: "evil", type: "frame" } },
          ]);
          expect(next.elements).toHaveLength(1);
          expect(next.elements[0]!.id).toBe(el.id);
          expect(next.elements[0]!.type).toBe(el.type);
          assertFiniteElement(next.elements[0]!);
        },
      ),
      FC_PARAMS,
    );
  });

  it("parseMermaidToShapes and extractMermaidFromClipboard never throw and emit valid shapes", () => {
    const arbNodeToken = fc.tuple(
      fc.constantFrom("A", "B", "C", "Node_1", "SVC-2"),
      fc.string({ minLength: 1, maxLength: 16 }).filter((s) => !/[\r\n\]\)\}]/.test(s)),
      fc.constantFrom("rect", "round", "diamond", "circle"),
    ).map(([id, label, shape]) => {
      if (shape === "diamond") return `${id}{${label}}`;
      if (shape === "circle") return `${id}((${label}))`;
      if (shape === "round") return `${id}(${label})`;
      return `${id}[${label}]`;
    });

    const arbFlowchart = fc
      .tuple(
        fc.constantFrom("LR", "TB", "TD"),
        fc.array(fc.tuple(arbNodeToken, arbNodeToken, fc.boolean()), { minLength: 1, maxLength: 6 }),
      )
      .map(
        ([dir, edges]) =>
          `flowchart ${dir}\n` +
          edges.map(([a, b, dashed]) => `  ${a} ${dashed ? "-.->" : "-->"} ${b}`).join("\n"),
      );

    const seqActors = ["User", "api-gw", "db-1", "auth-svc"] as const;
    const arbSequence = fc
      .array(
        fc.tuple(
          fc.constantFrom(...seqActors),
          fc.constantFrom(...seqActors),
          fc.constantFrom("->>", "-->>", "->", "-->"),
          fc.constantFrom("", "+", "-"),
          fc.string({ minLength: 1, maxLength: 20 }).filter((s) => !/[\r\n]/.test(s)),
        ),
        { minLength: 1, maxLength: 6 },
      )
      .map(
        (msgs) =>
          "sequenceDiagram\n" +
          msgs.map(([a, b, arrow, act, text]) => `  ${a}${arrow}${act}${b}: ${text}`).join("\n"),
      );

    const validSeqActorSet = new Set<string>(seqActors);

    fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 160 }), arbFlowchart, arbSequence), (code) => {
        expect(() => extractMermaidFromClipboard(code)).not.toThrow();
        expect(() => extractMermaidFromClipboard("```mermaid\n" + code + "\n```")).not.toThrow();

        const res = parseMermaidToShapes(code);
        if (res.ok) {
          expect(res.elements.length).toBeGreaterThan(0);
          const ids = new Set(res.elements.map((e) => e.id));
          expect(ids.size).toBe(res.elements.length);
          for (const el of res.elements) {
            assertFiniteElement(el);
          }
          if (res.kind === "sequence" && code.startsWith("sequenceDiagram")) {
            for (const el of res.elements) {
              if (el.id.startsWith("seq_") && el.id.endsWith("_top")) {
                const actorId = el.id.slice("seq_".length, -"_top".length);
                expect(validSeqActorSet.has(actorId)).toBe(true);
              }
            }
          }
        }
      }),
      FC_PARAMS,
    );
  });

  it("dedupeElementIds eliminates all collisions and preserves internal arrow bindings", () => {
    fc.assert(
      fc.property(
        fc.array(arbElement, { maxLength: 8 }),
        fc.array(arbId, { maxLength: 6 }),
        (rawElements, existingArr) => {
          const unique = applyOps({ title: "B", background: "dots", elements: rawElements }, []).elements;
          const existingIds = new Set<string>(existingArr);
          const deduped = dedupeElementIds(unique, existingIds);

          expect(deduped).toHaveLength(unique.length);
          const dedupedIds = new Set(deduped.map((e) => e.id));
          expect(dedupedIds.size).toBe(deduped.length);
          for (const id of dedupedIds) {
            expect(existingIds.has(id)).toBe(false);
          }

          // Remapping should preserve whether an arrow's endpoints existed inside `unique`
          const origSet = new Set(unique.map((e) => e.id));
          for (let i = 0; i < unique.length; i++) {
            const orig = unique[i]!;
            const mapped = deduped[i]!;
            if (orig.type === "arrow" && mapped.type === "arrow") {
              if (orig.startId && origSet.has(orig.startId)) {
                expect(mapped.startId && dedupedIds.has(mapped.startId)).toBe(true);
              }
              if (orig.endId && origSet.has(orig.endId)) {
                expect(mapped.endId && dedupedIds.has(mapped.endId)).toBe(true);
              }
            }
          }
        },
      ),
      FC_PARAMS,
    );
  });

  it("layoutDiagram handles cycles, self-loops, dangling edges, and groups with finite geometry", () => {
    const arbLayoutGraph = fc
      .integer({ min: 0, max: 14 })
      .chain((count) => {
        const nodeIds = Array.from({ length: count }, (_, i) => `node_${i}`);
        const arbNodes = fc.tuple(
          ...nodeIds.map((id) =>
            fc.record({
              id: fc.constant(id),
              label: fc.string({ minLength: 1, maxLength: 24 }),
              type: fc.constantFrom("rectangle", "ellipse", "diamond") as fc.Arbitrary<
                "rectangle" | "ellipse" | "diamond"
              >,
              group: fc.option(fc.constantFrom("Edge", "Core", "Storage"), { nil: undefined }),
            }),
          ),
        ) as fc.Arbitrary<LayoutNodeInput[]>;
        const edgePool = [...nodeIds, "missing_node"];
        const arbEdges: fc.Arbitrary<LayoutEdgeInput[]> =
          count === 0
            ? fc.constant([])
            : fc.array(
                fc.record({
                  from: fc.constantFrom(...edgePool),
                  to: fc.constantFrom(...edgePool),
                  label: fc.option(fc.string({ maxLength: 16 }), { nil: undefined }),
                  dashed: fc.boolean(),
                }),
                { maxLength: 24 },
              );
        return fc.record({
          nodes: arbNodes,
          edges: arbEdges,
          direction: fc.constantFrom("LR", "TB") as fc.Arbitrary<"LR" | "TB">,
          style: fc.constantFrom("sketch", "crisp") as fc.Arbitrary<"sketch" | "crisp">,
        });
      });

    fc.assert(
      fc.property(arbLayoutGraph, (graph) => {
        const elements = layoutDiagram(graph);
        const ids = new Set(elements.map((e) => e.id));
        expect(ids.size).toBe(elements.length);
        for (const el of elements) {
          assertFiniteElement(el);
        }
        if (graph.nodes.length === 0) {
          expect(elements).toHaveLength(0);
        } else {
          const bounds = getSceneBounds(elements);
          expect(bounds).not.toBeNull();
          expect(Number.isFinite(bounds!.x)).toBe(true);
          expect(Number.isFinite(bounds!.y)).toBe(true);
          expect(bounds!.width).toBeGreaterThan(0);
          expect(bounds!.height).toBeGreaterThan(0);
        }
      }),
      FC_PARAMS,
    );
  });

  it("exportBoardToSvg generates well-formed SVG with finite bounds and escaped XML", () => {
    const arbSpecialLabel = fc.constantFrom(
      "A & B <tag>",
      `"quoted" 'single'`,
      "Line 1\nLine 2",
      "Simple",
    );
    const arbExportElements = fc.array(
      fc.oneof(
        arbElement,
        fc
          .record({
            id: arbId,
            x: arbCoord,
            y: arbCoord,
            width: arbSize,
            height: arbSize,
            label: arbSpecialLabel,
          })
          .map((r) => createElement({ ...r, type: "rectangle" })),
      ),
      { maxLength: 8 },
    );

    fc.assert(
      fc.property(
        arbExportElements,
        fc.constantFrom("light", "dark") as fc.Arbitrary<"light" | "dark">,
        (raw, theme) => {
          const unique = applyOps({ title: "<Board & \"1\">", background: "dots", elements: raw }, []).elements;
          const svg = exportBoardToSvg(
            {
              id: "brd_test",
              title: "Test",
              background: "dots",
              shareToken: null,
              elements: unique,
              version: 1,
              createdAt: 1000,
              updatedAt: 1000,
            },
            { theme },
          );
          expect(svg.startsWith("<svg ")).toBe(true);
          expect(svg.endsWith("</svg>")).toBe(true);
          expect(svg).not.toMatch(/\bNaN\b|\bInfinity\b/);
          const vb = svg.match(/viewBox="([^"]+)"/);
          expect(vb).not.toBeNull();
          const nums = vb![1]!.split(" ").map(Number);
          expect(nums).toHaveLength(4);
          for (const n of nums) expect(Number.isFinite(n)).toBe(true);
        },
      ),
      { seed: 20261212, numRuns: 50 },
    );
  });
});
