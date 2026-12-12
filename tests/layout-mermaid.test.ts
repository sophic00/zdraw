import { describe, expect, it } from "vitest";
import { boundsIntersect, getElementBounds } from "../shared/geometry";
import { layoutDiagram } from "../shared/layout";
import { extractMermaidFromClipboard, parseMermaidFlowchart } from "../shared/mermaid";

describe("layoutDiagram & parseMermaidFlowchart", () => {
  it("lays out DAG with group frames and non-overlapping nodes, handling cycles safely", () => {
    const elements = layoutDiagram({
      direction: "LR",
      nodes: [
        { id: "client", label: "Browser", group: "Edge" },
        { id: "worker", label: "CF Worker", group: "Edge" },
        { id: "auth", label: "Auth Check", type: "diamond" },
        { id: "db", label: "BoardDO\nSQLite", type: "ellipse" },
      ],
      edges: [
        { from: "client", to: "worker", label: "HTTPS" },
        { from: "worker", to: "auth" },
        { from: "auth", to: "db", label: "allow" },
        { from: "db", to: "worker", label: "WS push", dashed: true }, // cycle back-edge!
      ],
    });

    const frames = elements.filter((e) => e.type === "frame");
    const shapes = elements.filter((e) => e.type !== "frame" && e.type !== "arrow");
    const arrows = elements.filter((e) => e.type === "arrow");

    expect(frames).toHaveLength(1);
    expect(frames[0]!.label).toBe("Edge");
    expect(shapes).toHaveLength(4);
    expect(arrows).toHaveLength(4);

    // Verify no pair of shape nodes overlap
    for (let i = 0; i < shapes.length; i++) {
      for (let j = i + 1; j < shapes.length; j++) {
        const b1 = getElementBounds(shapes[i]!);
        const b2 = getElementBounds(shapes[j]!);
        expect(boundsIntersect(b1, b2)).toBe(false);
      }
    }
  });

  it("parses Mermaid flowcharts with subgraphs and chained edges into editable elements", () => {
    const mermaid = `
      flowchart LR
        subgraph Backend
          API[Worker API] --> Auth{Valid Token?}
        end
        Client((User)) --> API
        Auth -- Yes --> Store[(Durable Object)]
    `;
    const res = parseMermaidFlowchart(mermaid);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.direction).toBe("LR");
    expect(res.elements.some((e) => e.type === "frame" && e.label === "Backend")).toBe(true);
    expect(res.elements.some((e) => e.type === "diamond" && e.label === "Valid Token?")).toBe(true);
    expect(res.elements.some((e) => e.type === "ellipse" && e.label === "User")).toBe(true);
    expect(res.elements.some((e) => e.type === "arrow" && e.label === "Yes")).toBe(true);
  });

  it("rejects non-flowchart diagrams for shape conversion cleanly", () => {
    const res = parseMermaidFlowchart(`sequenceDiagram\n  Alice->>Bob: Hello`);
    expect(res.ok).toBe(false);
  });

  it("extracts raw and fenced Mermaid code from clipboard text", () => {
    expect(extractMermaidFromClipboard("flowchart LR\n  A --> B")).toBe("flowchart LR\n  A --> B");
    expect(extractMermaidFromClipboard("sequenceDiagram\n  A->>B: Ping")).toBe(
      "sequenceDiagram\n  A->>B: Ping",
    );
    expect(
      extractMermaidFromClipboard("```mermaid\nflowchart TD\n  Start --> End\n```"),
    ).toBe("flowchart TD\n  Start --> End");
    expect(extractMermaidFromClipboard("```\nerDiagram\n  USER ||--o{ ORDER : places\n```")).toBe(
      "erDiagram\n  USER ||--o{ ORDER : places",
    );
    expect(extractMermaidFromClipboard("hello world just plain text")).toBeNull();
    expect(extractMermaidFromClipboard("const x = 42;")).toBeNull();
    expect(extractMermaidFromClipboard("   \n  ")).toBeNull();
  });
});
