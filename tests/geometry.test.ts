import { describe, expect, it } from "vitest";
import {
  buildElementMap,
  hitTestElement,
  intersectShapeBoundary,
  resolveArrowEndpoints,
} from "../shared/geometry";
import { createElement } from "../shared/schema";

describe("geometry", () => {
  it("intersects rectangle, ellipse, and diamond boundaries accurately", () => {
    const rect = createElement({ id: "r", type: "rectangle", x: 0, y: 0, width: 100, height: 60 });
    const [rx, ry] = intersectShapeBoundary(rect, 300, 30, 4);
    expect(rx).toBeCloseTo(104, 1);
    expect(ry).toBeCloseTo(30, 1);

    const ell = createElement({ id: "e", type: "ellipse", x: 0, y: 0, width: 100, height: 60 });
    const [ex, ey] = intersectShapeBoundary(ell, 50, 200, 4);
    expect(ex).toBeCloseTo(50, 1);
    expect(ey).toBeCloseTo(64, 1);

    const dia = createElement({ id: "d", type: "diamond", x: 0, y: 0, width: 100, height: 100 });
    const [dx, dy] = intersectShapeBoundary(dia, 50, -100, 0);
    expect(dx).toBeCloseTo(50, 1);
    expect(dy).toBeCloseTo(0, 1);
  });

  it("resolves bound arrow endpoints between two shapes", () => {
    const a = createElement({ id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 60 });
    const b = createElement({ id: "b", type: "rectangle", x: 200, y: 0, width: 100, height: 60 });
    const arrow = createElement({
      id: "arr",
      type: "arrow",
      x: 50,
      y: 30,
      points: [
        [0, 0],
        [200, 0],
      ],
      startId: "a",
      endId: "b",
    });
    const map = buildElementMap([a, b, arrow]);
    if (arrow.type !== "arrow") throw new Error("expected arrow");
    const { start, end } = resolveArrowEndpoints(arrow, map);
    expect(start[0]).toBeCloseTo(104, 1);
    expect(end[0]).toBeCloseTo(195, 1);
  });

  it("hit-tests rectangle, ellipse, diamond, arrow, and frame border", () => {
    const rect = createElement({ id: "r", type: "rectangle", x: 10, y: 10, width: 100, height: 50 });
    const ell = createElement({ id: "e", type: "ellipse", x: 200, y: 10, width: 100, height: 100 });
    const dia = createElement({ id: "d", type: "diamond", x: 400, y: 10, width: 100, height: 100 });
    const frame = createElement({ id: "f", type: "frame", x: 0, y: 200, width: 300, height: 200, label: "Group" });
    const arr = createElement({
      id: "arr",
      type: "arrow",
      x: 110,
      y: 35,
      points: [
        [0, 0],
        [90, 0],
      ],
    });
    const map = buildElementMap([rect, ell, dia, frame, arr]);

    expect(hitTestElement(50, 30, rect, map, 6)).toBe(true);
    expect(hitTestElement(500, 30, rect, map, 6)).toBe(false);

    // Corner outside ellipse should miss even inside bounding box
    expect(hitTestElement(202, 12, ell, map, 0)).toBe(false);
    expect(hitTestElement(250, 60, ell, map, 0)).toBe(true);

    // Corner outside diamond should miss
    expect(hitTestElement(405, 15, dia, map, 0)).toBe(false);
    expect(hitTestElement(450, 60, dia, map, 0)).toBe(true);

    // Arrow midpoint hits, far away misses
    expect(hitTestElement(155, 35, arr, map, 8)).toBe(true);
    expect(hitTestElement(155, 80, arr, map, 8)).toBe(false);

    // Frame hits on border/header, not dead center so inner shapes are clickable
    expect(hitTestElement(15, 208, frame, map, 6)).toBe(true);
    expect(hitTestElement(150, 300, frame, map, 6)).toBe(false);
  });
});
