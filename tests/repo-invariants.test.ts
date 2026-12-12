import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");

function collectTsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("repo invariants", () => {
  it("forbids legacy parseMermaidFlowchart calls outside shared/mermaid.ts", () => {
    const offenders: string[] = [];
    for (const dir of ["worker", "src"]) {
      for (const file of collectTsFiles(path.join(ROOT, dir))) {
        const src = readFileSync(file, "utf8");
        if (src.includes("parseMermaidFlowchart")) {
          offenders.push(path.relative(ROOT, file));
        }
      }
    }
    expect(
      offenders,
      "Use parseMermaidToShapes or buildMermaidImportElements from shared/mermaid.ts instead of parseMermaidFlowchart",
    ).toEqual([]);
  });

  it("forbids unsafe 'as unknown as' RPC casts in worker/store.ts", () => {
    const storeSrc = readFileSync(path.join(ROOT, "worker/store.ts"), "utf8");
    expect(
      storeSrc.includes("as unknown as"),
      "Use BoardSnapshotSchema.parse in worker/store.ts instead of 'as unknown as' casts",
    ).toBe(false);
  });

  it("keeps @cloudflare/vite-plugin below major v2 while wrangler.jsonc is the active config", () => {
    const hasWrangler = existsSync(path.join(ROOT, "wrangler.jsonc"));
    const hasCloudflareConfig = existsSync(path.join(ROOT, "cloudflare.config.ts"));
    if (!hasWrangler || hasCloudflareConfig) return;

    const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      devDependencies?: Record<string, string>;
      dependencies?: Record<string, string>;
    };
    const spec =
      pkg.devDependencies?.["@cloudflare/vite-plugin"] ??
      pkg.dependencies?.["@cloudflare/vite-plugin"] ??
      "";
    const majorMatch = spec.match(/(\d+)/);
    const major = majorMatch ? Number(majorMatch[1]) : 0;
    expect(
      major,
      "@cloudflare/vite-plugin v2 dropped wrangler.jsonc support; keep <2.x or migrate to cloudflare.config.ts",
    ).toBeLessThan(2);
  });
});
