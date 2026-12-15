import { describe, expect, it } from "vitest";
import { applyOps, computeInverseOps, duplicateElements, validatePatchOp } from "../shared/ops";
import { createElement } from "../shared/schema";

describe("applyOps", () => {
  it("upserts idempotently and sorts deterministically by zIndex", () => {
    const a = createElement({ id: "a", type: "rectangle", x: 10, y: 10, zIndex: 5, label: "A" });
    const b = createElement({ id: "b", type: "ellipse", x: 200, y: 10, zIndex: 1, label: "B" });

    const s1 = applyOps({ title: "Board", background: "dots", elements: [] }, [
      { op: "upsert", elements: [a, b] },
      { op: "upsert", elements: [{ ...a, label: "A2" }] },
    ]);

    expect(s1.elements).toHaveLength(2);
    expect(s1.elements[0]!.id).toBe("b");
    expect(s1.elements[1]!.id).toBe("a");
    expect(s1.elements[1]!.label).toBe("A2");
  });

  it("patches properties without mutating id or type", () => {
    const r = createElement({ id: "r1", type: "rectangle", x: 0, y: 0, width: 100, height: 60 });
    const s1 = applyOps({ title: "Board", background: "dots", elements: [r] }, [
      { op: "patch", id: "r1", changes: { id: "hacked", type: "ellipse", x: 50, label: "Updated" } },
    ]);
    expect(s1.elements[0]!.id).toBe("r1");
    expect(s1.elements[0]!.type).toBe("rectangle");
    expect(s1.elements[0]!.x).toBe(50);
    expect(s1.elements[0]!.label).toBe("Updated");
  });

  it("unbinds arrows cleanly when a connected shape is deleted", () => {
    const n1 = createElement({ id: "n1", type: "rectangle", x: 0, y: 0, width: 100, height: 60 });
    const n2 = createElement({ id: "n2", type: "rectangle", x: 300, y: 0, width: 100, height: 60 });
    const arr = createElement({
      id: "arr1",
      type: "arrow",
      x: 50,
      y: 30,
      points: [
        [0, 0],
        [300, 0],
      ],
      startId: "n1",
      endId: "n2",
    });

    const next = applyOps({ title: "Board", background: "dots", elements: [n1, n2, arr] }, [
      { op: "delete", ids: ["n2"] },
    ]);

    expect(next.elements.map((e) => e.id)).toEqual(["n1", "arr1"]);
    const updatedArr = next.elements.find((e) => e.id === "arr1");
    expect(updatedArr?.type).toBe("arrow");
    if (updatedArr?.type === "arrow") {
      expect(updatedArr.startId).toBe("n1");
      expect(updatedArr.endId).toBeUndefined();
      // Endpoint should remain near n2's left border (~295) rather than snapping to 0
      const endWorldX = updatedArr.x + updatedArr.points[1]![0];
      expect(endWorldX).toBeGreaterThan(280);
      expect(endWorldX).toBeLessThan(310);
    }
  });

  it("supports replace_all and set_meta", () => {
    const r = createElement({ id: "r1", type: "rectangle", x: 0, y: 0 });
    const next = applyOps({ title: "Old", background: "dots", elements: [r] }, [
      { op: "set_meta", title: "New Title", background: "grid" },
      { op: "replace_all", elements: [] },
    ]);
    expect(next.title).toBe("New Title");
    expect(next.background).toBe("grid");
    expect(next.elements).toHaveLength(0);
  });

  it("computeInverseOps restores arrows unbound by deleting connected shapes", () => {
    const n1 = createElement({ id: "n1", type: "rectangle", x: 0, y: 0, width: 100, height: 60 });
    const n2 = createElement({ id: "n2", type: "rectangle", x: 300, y: 0, width: 100, height: 60 });
    const arr = createElement({
      id: "arr1",
      type: "arrow",
      x: 50,
      y: 30,
      points: [
        [0, 0],
        [300, 0],
      ],
      startId: "n1",
      endId: "n2",
    });

    const initial = { title: "Board", background: "dots" as const, elements: [n1, n2, arr] };
    const ops = [{ op: "delete" as const, ids: ["n2"] }];
    const inverse = computeInverseOps(initial.elements, ops);
    const afterDelete = applyOps(initial, ops);
    const afterUndo = applyOps(afterDelete, inverse);

    expect(afterUndo.elements).toEqual(initial.elements);
  });

  it("validates patches with structured not_found and invalid reasons", () => {
    const r = createElement({ id: "r1", type: "rectangle", x: 0, y: 0, width: 100, height: 60 });
    expect(validatePatchOp(undefined, { id: "missing", changes: { x: 10 } })).toMatchObject({
      ok: false,
      reason: "not_found",
    });
    expect(validatePatchOp(r, { id: "r1", changes: { opacity: 42 } })).toMatchObject({
      ok: false,
      reason: "invalid",
    });
    const ok = validatePatchOp(r, { id: "r1", changes: { id: "spoof", type: "ellipse", x: 50 } });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.element.id).toBe("r1");
      expect(ok.element.type).toBe("rectangle");
      expect(ok.element.x).toBe(50);
    }
  });

  it("duplicates selected elements with fresh seeds, remapped internal arrows, and baked external arrows", () => {
    const n1 = createElement({ id: "n1", type: "rectangle", x: 0, y: 0, width: 100, height: 60 });
    const n2 = createElement({ id: "n2", type: "rectangle", x: 200, y: 0, width: 100, height: 60 });
    const n3 = createElement({ id: "n3", type: "rectangle", x: 400, y: 0, width: 100, height: 60 });
    const internalArrow = createElement({
      id: "arr_in",
      type: "arrow",
      x: 50,
      y: 30,
      points: [
        [0, 0],
        [200, 0],
      ],
      startId: "n1",
      endId: "n2",
    });
    const mixedArrow = createElement({
      id: "arr_ext",
      type: "arrow",
      x: 250,
      y: 30,
      points: [
        [0, 0],
        [200, 0],
      ],
      startId: "n2",
      endId: "n3",
    });

    const clones = duplicateElements(
      [n1, n2, n3, internalArrow, mixedArrow],
      new Set(["n1", "n2", "arr_in", "arr_ext"]),
      24,
    );
    expect(clones).toHaveLength(4);
    const clonedN1 = clones.find((e) => e.x === 24 && e.type === "rectangle")!;
    const clonedN2 = clones.find((e) => e.x === 224 && e.type === "rectangle")!;
    expect(clonedN1.id).not.toBe("n1");
    expect(clonedN1.seed).not.toBe(n1.seed);

    const clonedIn = clones[2]!;
    expect(clonedIn.type === "arrow" && clonedIn.startId).toBe(clonedN1.id);
    expect(clonedIn.type === "arrow" && clonedIn.endId).toBe(clonedN2.id);

    const clonedExt = clones[3]!;
    expect(clonedExt.type === "arrow" && clonedExt.startId).toBe(clonedN2.id);
    expect(clonedExt.type === "arrow" && clonedExt.endId).toBeUndefined();
    if (clonedExt.type === "arrow") {
      // Unbound external endpoint is baked with +24 offset near n3's left edge (~395 + 24)
      expect(clonedExt.x + clonedExt.points[1]![0]).toBeGreaterThan(410);
    }
  });
});
