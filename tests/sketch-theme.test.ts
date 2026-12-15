import rough from "roughjs";
import { describe, expect, it } from "vitest";
import { exportBoardToSvg } from "../shared/exportSvg";
import { createElement, type BoardSnapshot } from "../shared/schema";
import {
  drawableToSvgPaths,
  getAdaptiveRadius,
  getArrowLabelAnchor,
  roundedDiamondSvgPath,
  roundedPolylineSvgPath,
  roundedRectSvgPath,
} from "../shared/sketch";
import {
  getCanvasBg,
  resolveFill,
  resolveLabelColor,
  resolveStroke,
} from "../shared/theme";

describe("sketch & theme", () => {
  it("generates soft rounded geometry paths and roughjs SVG paths", () => {
    expect(getAdaptiveRadius(160, 64, true)).toBe(16);
    expect(getAdaptiveRadius(160, 64, false)).toBe(0);

    const rectPath = roundedRectSvgPath(10, 20, 120, 60, 15);
    expect(rectPath).toContain("Q 130 20 130 35");

    const diamondPath = roundedDiamondSvgPath(0, 0, 120, 80);
    expect(diamondPath).toContain("Q 60.00 0.00");

    const polyPath = roundedPolylineSvgPath([
      [0, 0],
      [100, 0],
      [100, 80],
    ]);
    expect(polyPath).toContain("Q 100.00 0.00");

    const gen = rough.generator();
    const drawable = gen.path(rectPath, {
      seed: 7,
      roughness: 1.5,
      stroke: "#0F172A",
      fill: "#93C5FD",
      fillStyle: "hachure",
    });
    const svg = drawableToSvgPaths(gen, drawable);
    expect(svg).toContain("<path");
    expect(svg).toContain('stroke-linecap="round"');
  });

  it("uses Modal crisp black dark theme and readable dark-mode hachure fills & labels", () => {
    expect(getCanvasBg("dark")).toBe("#040804");
    expect(getCanvasBg("light")).toBe("#F8FAFC");
    expect(resolveStroke("#0F172A", "dark")).toBe("#F2F2F2");

    // Hachure palette fills map to visible dark-mode tones, not bright pastels
    expect(resolveFill("#DBEAFE", "hachure", "dark")).toBe("#25467A");
    expect(resolveFill("#DBEAFE", "solid", "dark")).toBe("#162645");

    // Labels inside hachured or solid palette shapes stay crisp light on dark theme
    expect(resolveLabelColor("#0F172A", "#DBEAFE", "hachure", "dark")).toBe("#F2F2F2");
    expect(resolveLabelColor("#0F172A", "#DBEAFE", "solid", "dark")).toBe("#F2F2F2");

    // Custom unmapped bright solid fill switches label to dark ink for contrast
    expect(resolveLabelColor("#0F172A", "#FEF08A", "solid", "dark")).toBe("#0F172A");
  });

  it("exports sketchy rough SVG paths and crisp black dark background", () => {
    const rect = createElement({
      id: "r1",
      type: "rectangle",
      x: 40,
      y: 40,
      width: 160,
      height: 64,
      label: "Worker",
      fill: "#DBEAFE",
    });
    const arrow = createElement({
      id: "a1",
      type: "arrow",
      x: 200,
      y: 72,
      points: [
        [0, 0],
        [100, 0],
      ],
      routing: "curved",
    });
    const crispRect = createElement({
      id: "r2",
      type: "rectangle",
      x: 320,
      y: 40,
      width: 120,
      height: 64,
      roughness: 0,
      fillStyle: "solid",
    });

    const board: BoardSnapshot = {
      id: "b1",
      title: "Test",
      background: "dots",
      shareToken: null,
      version: 1,
      createdAt: 0,
      updatedAt: 0,
      elements: [rect, arrow, crispRect],
    };

    const darkSvg = exportBoardToSvg(board, { theme: "dark" });
    expect(darkSvg).toContain('fill="#040804"');
    expect(darkSvg).toContain("Excalifont");
    expect(darkSvg).toContain('stroke="#25467A"');
    expect(darkSvg).toContain("<rect x=\"320\"");

    const lightSvg = exportBoardToSvg(board, { theme: "light" });
    expect(lightSvg).toContain('fill="#F8FAFC"');
    expect(lightSvg).toContain('stroke="#93C5FD"');
  });

  it("centers arrow labels at the visual path midpoint rather than the endpoint", () => {
    // 2-point straight arrow: midpoint, never endpoint [100, 40]
    expect(
      getArrowLabelAnchor([
        [0, 0],
        [100, 40],
      ]),
    ).toEqual([50, 20]);

    // 4-point orthogonal arrow: midpoint of middle segment
    expect(
      getArrowLabelAnchor([
        [0, 0],
        [50, 0],
        [50, 80],
        [100, 80],
      ]),
    ).toEqual([50, 40]);

    // 3-point polyline: center vertex
    expect(
      getArrowLabelAnchor([
        [0, 0],
        [40, 20],
        [80, 0],
      ]),
    ).toEqual([40, 20]);

    // Quadratic curve: 0.25*P0 + 0.5*C + 0.25*P1
    expect(
      getArrowLabelAnchor(
        [
          [0, 0],
          [100, 0],
        ],
        [50, 40],
      ),
    ).toEqual([50, 20]);
  });

  it("embeds @font-face CSS and sizes multiline arrow label backgrounds cleanly in SVG export", () => {
    const arrow = createElement({
      id: "arr_ml",
      type: "arrow",
      x: 0,
      y: 0,
      points: [
        [0, 0],
        [200, 0],
      ],
      label: "Line one\nMuch longer line two",
    });
    const board: BoardSnapshot = {
      id: "b2",
      title: "Multiline",
      background: "dots",
      shareToken: null,
      version: 1,
      createdAt: 0,
      updatedAt: 0,
      elements: [arrow],
    };

    const svg = exportBoardToSvg(board, {
      theme: "light",
      embeddedFontCss: "@font-face{font-family:'Excalifont';src:url('data:font/woff2;base64,AAA');}",
    });
    expect(svg).toContain("<defs><style>@font-face");
    const pillRect = svg.match(/<rect x="[^"]+" y="[^"]+" width="([^"]+)" height="([^"]+)" rx="6"/);
    expect(pillRect).not.toBeNull();
    expect(Number(pillRect![1])).toBeGreaterThan(120);
    expect(Number(pillRect![2])).toBeGreaterThan(24);
  });
});
