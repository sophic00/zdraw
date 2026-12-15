import { z } from "zod";
import { buildElementMap, resolveArrowEndpoints } from "./geometry";
import {
  BackgroundStyleSchema,
  type BackgroundStyle,
  type CanvasElement,
  CanvasElementSchema,
  newElementId,
  type Point,
  seedFromId,
} from "./schema";

export const UpsertOpSchema = z.object({
  op: z.literal("upsert"),
  elements: z.array(CanvasElementSchema).max(1000),
});

export const PatchOpSchema = z.object({
  op: z.literal("patch"),
  id: z.string().min(1).max(128),
  changes: z.record(z.string(), z.unknown()),
});

export const DeleteOpSchema = z.object({
  op: z.literal("delete"),
  ids: z.array(z.string().min(1).max(128)).max(1000),
});

export const ReplaceAllOpSchema = z.object({
  op: z.literal("replace_all"),
  elements: z.array(CanvasElementSchema).max(2000),
});

export const SetMetaOpSchema = z.object({
  op: z.literal("set_meta"),
  title: z.string().min(1).max(160).optional(),
  background: BackgroundStyleSchema.optional(),
});

export const BoardOpSchema = z.discriminatedUnion("op", [
  UpsertOpSchema,
  PatchOpSchema,
  DeleteOpSchema,
  ReplaceAllOpSchema,
  SetMetaOpSchema,
]);

export type BoardOp = z.infer<typeof BoardOpSchema>;

export interface BoardStateSlice {
  title: string;
  background: BackgroundStyle;
  elements: CanvasElement[];
}

export type PatchValidationResult =
  | { ok: true; element: CanvasElement }
  | { ok: false; reason: "not_found" | "invalid"; error: string };

export function validatePatchOp(
  existing: CanvasElement | undefined,
  op: { id: string; changes: Record<string, unknown> },
): PatchValidationResult {
  if (!existing) {
    return { ok: false, reason: "not_found", error: "Element not found" };
  }
  // Preserve id and type immutably
  const candidate = {
    ...existing,
    ...op.changes,
    id: existing.id,
    type: existing.type,
  };
  const parsed = CanvasElementSchema.safeParse(candidate);
  if (parsed.success) {
    return { ok: true, element: parsed.data };
  }
  return {
    ok: false,
    reason: "invalid",
    error: parsed.error.issues[0]?.message ?? "Invalid patch",
  };
}

export function sortElementsDeterministic(elements: CanvasElement[]): CanvasElement[] {
  return [...elements].sort((a, b) => {
    if (a.zIndex !== b.zIndex) return a.zIndex - b.zIndex;
    return a.id.localeCompare(b.id);
  });
}

export function applyOps(state: BoardStateSlice, ops: readonly BoardOp[]): BoardStateSlice {
  let title = state.title;
  let background = state.background;
  const map = new Map<string, CanvasElement>();
  for (const el of state.elements) {
    map.set(el.id, el);
  }

  for (const op of ops) {
    if (op.op === "set_meta") {
      if (op.title !== undefined) title = op.title;
      if (op.background !== undefined) background = op.background;
      continue;
    }

    if (op.op === "replace_all") {
      map.clear();
      for (const el of op.elements) {
        map.set(el.id, el);
      }
      continue;
    }

    if (op.op === "upsert") {
      for (const el of op.elements) {
        map.set(el.id, el);
      }
      continue;
    }

    if (op.op === "patch") {
      const validated = validatePatchOp(map.get(op.id), op);
      if (validated.ok) {
        map.set(op.id, validated.element);
      }
      continue;
    }

    if (op.op === "delete") {
      if (op.ids.length === 0) continue;
      const deleteSet = new Set(op.ids);
      const snapshotBefore = new Map(map);

      // Unbind any surviving arrows referencing deleted targets so they stay at current endpoints
      for (const [id, el] of map.entries()) {
        if (deleteSet.has(id) || el.type !== "arrow") continue;
        const startDeleted = Boolean(el.startId && deleteSet.has(el.startId));
        const endDeleted = Boolean(el.endId && deleteSet.has(el.endId));
        if (!startDeleted && !endDeleted) continue;

        const { start, end } = resolveArrowEndpoints(el, snapshotBefore);
        const relPoints: Point[] =
          el.points.length <= 2
            ? [
                [0, 0],
                [end[0] - start[0], end[1] - start[1]],
              ]
            : el.points;

        map.set(id, {
          ...el,
          x: el.points.length <= 2 ? start[0] : el.x,
          y: el.points.length <= 2 ? start[1] : el.y,
          points: relPoints,
          startId: startDeleted ? undefined : el.startId,
          endId: endDeleted ? undefined : el.endId,
        });
      }

      for (const id of deleteSet) {
        map.delete(id);
      }
    }
  }

  return {
    title,
    background,
    elements: sortElementsDeterministic(Array.from(map.values())),
  };
}

/**
 * Computes inverse operations that restore `beforeElements` after applying `ops`,
 * including any surviving arrows unbound by element deletions.
 */
export function computeInverseOps(
  beforeElements: readonly CanvasElement[],
  ops: readonly BoardOp[],
): BoardOp[] {
  const afterElements = applyOps(
    { title: "", background: "dots", elements: [...beforeElements] },
    ops,
  ).elements;

  const beforeMap = new Map<string, CanvasElement>();
  for (const el of beforeElements) {
    beforeMap.set(el.id, el);
  }
  const afterMap = new Map<string, CanvasElement>();
  for (const el of afterElements) {
    afterMap.set(el.id, el);
  }

  const toDelete: string[] = [];
  for (const id of afterMap.keys()) {
    if (!beforeMap.has(id)) {
      toDelete.push(id);
    }
  }
  const toDeleteSet = new Set(toDelete);

  const toRestore: CanvasElement[] = [];
  for (const [id, beforeEl] of beforeMap.entries()) {
    const afterEl = afterMap.get(id);
    if (
      !afterEl ||
      JSON.stringify(afterEl) !== JSON.stringify(beforeEl) ||
      (beforeEl.type === "arrow" &&
        ((beforeEl.startId && toDeleteSet.has(beforeEl.startId)) ||
          (beforeEl.endId && toDeleteSet.has(beforeEl.endId))))
    ) {
      toRestore.push(beforeEl);
    }
  }

  const inverse: BoardOp[] = [];
  if (toDelete.length > 0) {
    inverse.push({ op: "delete", ids: toDelete });
  }
  if (toRestore.length > 0) {
    inverse.push({ op: "upsert", elements: toRestore });
  }
  return inverse;
}

/**
 * Clones selected elements with fresh IDs and seeds, remapping internal
 * arrow bindings and unbinding external arrow ends with shifted baked endpoints.
 */
export function duplicateElements(
  allElements: readonly CanvasElement[],
  selectedIds: ReadonlySet<string>,
  offset = 24,
): CanvasElement[] {
  const elementMap = buildElementMap(allElements);
  const selected = allElements.filter((e) => selectedIds.has(e.id));
  if (selected.length === 0) return [];

  const idMap = new Map<string, string>();
  for (const el of selected) {
    idMap.set(el.id, newElementId(el.type.slice(0, 4)));
  }

  return selected.map((el) => {
    const newId = idMap.get(el.id)!;
    const newSeed = seedFromId(newId);

    if (el.type === "arrow") {
      const startRemapped = el.startId ? idMap.get(el.startId) : undefined;
      const endRemapped = el.endId ? idMap.get(el.endId) : undefined;
      const hasExternalBinding =
        (Boolean(el.startId) && !startRemapped) || (Boolean(el.endId) && !endRemapped);

      if (hasExternalBinding && el.points.length <= 2) {
        const { start, end } = resolveArrowEndpoints(el, elementMap);
        return {
          ...el,
          id: newId,
          seed: newSeed,
          x: start[0] + offset,
          y: start[1] + offset,
          points: [
            [0, 0],
            [end[0] - start[0], end[1] - start[1]],
          ],
          startId: startRemapped,
          endId: endRemapped,
        };
      }

      return {
        ...el,
        id: newId,
        seed: newSeed,
        x: el.x + offset,
        y: el.y + offset,
        points: el.points.map(([px, py]) => [px, py] as Point),
        startId: startRemapped,
        endId: endRemapped,
      };
    }

    if (el.type === "freedraw") {
      return {
        ...el,
        id: newId,
        seed: newSeed,
        x: el.x + offset,
        y: el.y + offset,
        points: el.points.map(([px, py]) => [px, py] as Point),
      };
    }

    return {
      ...el,
      id: newId,
      seed: newSeed,
      x: el.x + offset,
      y: el.y + offset,
    };
  });
}
