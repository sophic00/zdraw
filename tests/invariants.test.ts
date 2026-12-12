// @vitest-environment happy-dom
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { layoutDiagram } from "../shared/layout";
import { parseMermaidSequence, parseMermaidToShapes } from "../shared/mermaid";
import {
  createElement,
  fitTextBox,
  migrateLegacyElementStyle,
  SKETCH_DEFAULTS,
} from "../shared/schema";
import { getCanvasBg, getSurfaceBg, PELE_THEME_VARS } from "../shared/theme";
import { Store } from "../src/state";

const ROOT = resolve(import.meta.dirname, "..");

function parseCssCustomProps(css: string, selector: string): Map<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`));
  if (!match) {
    throw new Error(`CSS block not found for selector: ${selector}`);
  }
  const map = new Map<string, string>();
  for (const propMatch of match[1]!.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    map.set(propMatch[1]!.trim().toLowerCase(), propMatch[2]!.trim());
  }
  return map;
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (/\.(ts|css)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe("repo invariants", () => {
  it("keeps CSS theme tokens in sync with shared/theme.ts and bans legacy navy dark colors", () => {
    const css = readFileSync(join(ROOT, "src/styles.css"), "utf8");
    const lightVars = parseCssCustomProps(css, ":root");
    const darkVars = parseCssCustomProps(css, '[data-theme="dark"]');

    for (const [theme, vars] of [
      ["light", lightVars],
      ["dark", darkVars],
    ] as const) {
      expect(vars.get("--bg-paper")?.toUpperCase()).toBe(getCanvasBg(theme).toUpperCase());
      expect(vars.get("--surface")?.toUpperCase()).toBe(getSurfaceBg(theme).toUpperCase());

      const pele = PELE_THEME_VARS[theme];
      expect(vars.get("--pele-bg")?.toUpperCase()).toBe(pele.bg.toUpperCase());
      expect(vars.get("--pele-surface")?.toUpperCase()).toBe(pele.surface.toUpperCase());
      expect(vars.get("--pele-surface-alt")?.toUpperCase()).toBe(pele.surfaceAlt.toUpperCase());
      expect(vars.get("--pele-fg")?.toUpperCase()).toBe(pele.fg.toUpperCase());
      expect(vars.get("--pele-muted")?.toUpperCase()).toBe(pele.muted.toUpperCase());
      expect(vars.get("--pele-border")?.toUpperCase()).toBe(pele.border.toUpperCase());
      expect(vars.get("--pele-line")?.toUpperCase()).toBe(pele.line.toUpperCase());
      expect(vars.get("--pele-accent")?.toUpperCase()).toBe(pele.accent.toUpperCase());
    }

    const legacyHex = /#(?:0b1120|111827)\b/i;
    for (const file of [...collectSourceFiles(join(ROOT, "src")), ...collectSourceFiles(join(ROOT, "shared"))]) {
      const text = readFileSync(file, "utf8");
      expect(text, `Legacy navy-slate dark color found in ${file}`).not.toMatch(legacyHex);
    }
  });

  it("derives all sketch defaults from SKETCH_DEFAULTS and migrates legacy element styles idempotently", () => {
    const rect = createElement({ type: "rectangle" });
    expect(rect.fontFamily).toBe(SKETCH_DEFAULTS.fontFamily);
    expect(rect.roughness).toBe(SKETCH_DEFAULTS.roughness);
    expect(rect.fillStyle).toBe(SKETCH_DEFAULTS.fillStyle);

    const frame = createElement({ type: "frame" });
    expect(frame.roughness).toBe(SKETCH_DEFAULTS.frameRoughness);

    const laidOut = layoutDiagram({ nodes: [{ id: "a", label: "A", group: "G" }], edges: [] });
    const laidShape = laidOut.find((e) => e.type === "rectangle")!;
    const laidFrame = laidOut.find((e) => e.type === "frame")!;
    expect(laidShape.fontFamily).toBe(SKETCH_DEFAULTS.fontFamily);
    expect(laidShape.roughness).toBe(SKETCH_DEFAULTS.roughness);
    expect(laidShape.fillStyle).toBe(SKETCH_DEFAULTS.fillStyle);
    expect(laidFrame.roughness).toBe(SKETCH_DEFAULTS.frameRoughness);

    const flow = parseMermaidToShapes("flowchart LR\n  A --> B");
    expect(flow.ok).toBe(true);
    if (flow.ok) {
      const node = flow.elements.find((e) => e.type === "rectangle")!;
      expect(node.fontFamily).toBe(SKETCH_DEFAULTS.fontFamily);
      expect(node.roughness).toBe(SKETCH_DEFAULTS.roughness);
    }

    const seq = parseMermaidSequence("sequenceDiagram\n  A->>B: Ping");
    expect(seq.ok).toBe(true);
    if (seq.ok) {
      const box = seq.elements.find((e) => e.type === "rectangle")!;
      expect(box.fontFamily).toBe(SKETCH_DEFAULTS.fontFamily);
      expect(box.roughness).toBe(SKETCH_DEFAULTS.roughness);
    }

    const store = new Store();
    expect(store.state.defaults.fontFamily).toBe(SKETCH_DEFAULTS.fontFamily);
    expect(store.state.defaults.roughness).toBe(SKETCH_DEFAULTS.roughness);
    expect(store.state.defaults.fillStyle).toBe(SKETCH_DEFAULTS.fillStyle);

    // Legacy shape with sans + 1.2 roughness migrates once
    const legacyShape = createElement({
      type: "rectangle",
      fontFamily: "sans",
      roughness: 1.2,
    });
    const migratedShape = migrateLegacyElementStyle(legacyShape);
    expect(migratedShape.changed).toBe(true);
    expect(migratedShape.element.fontFamily).toBe("hand");
    expect(migratedShape.element.roughness).toBe(1.5);
    expect(migrateLegacyElementStyle(migratedShape.element).changed).toBe(false);

    // Legacy frame with roughness 0 migrates to frameRoughness
    const legacyFrame = createElement({
      type: "frame",
      fontFamily: "sans",
      roughness: 0,
    });
    const migratedFrame = migrateLegacyElementStyle(legacyFrame);
    expect(migratedFrame.changed).toBe(true);
    expect(migratedFrame.element.roughness).toBe(SKETCH_DEFAULTS.frameRoughness);
    expect(migratedFrame.element.fontFamily).toBe("hand");

    // Explicit mono or crisp non-frame shape does not migrate
    const explicitMono = createElement({
      type: "rectangle",
      fontFamily: "mono",
      roughness: 0,
    });
    expect(migrateLegacyElementStyle(explicitMono)).toEqual({
      element: explicitMono,
      changed: false,
    });
  });

  it("clamps font sizes in fitTextBox and scales bounding box dimensions monotonically", () => {
    expect(fitTextBox("hi", 200, "hand").fontSize).toBe(96);
    expect(fitTextBox("hi", 1, "hand").fontSize).toBe(8);

    const small = fitTextBox("Hello", 15, "hand");
    const large = fitTextBox("Hello", 40, "hand");
    expect(large.width).toBeGreaterThan(small.width);
    expect(large.height).toBeGreaterThan(small.height);
  });
});
