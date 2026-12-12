import { describe, expect, it } from "vitest";
import { boundsIntersect, getElementBounds } from "../shared/geometry";
import { layoutDiagram } from "../shared/layout";
import {
  extractMermaidFromClipboard,
  parseMermaidSequence,
  parseMermaidToShapes,
} from "../shared/mermaid";

describe("layoutDiagram & parseMermaidToShapes", () => {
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
    const res = parseMermaidToShapes(mermaid);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.kind).toBe("flowchart");
    expect(res.direction).toBe("LR");
    expect(res.elements.some((e) => e.type === "frame" && e.label === "Backend")).toBe(true);
    expect(res.elements.some((e) => e.type === "diamond" && e.label === "Valid Token?")).toBe(true);
    expect(res.elements.some((e) => e.type === "ellipse" && e.label === "User")).toBe(true);
    expect(res.elements.some((e) => e.type === "arrow" && e.label === "Yes")).toBe(true);
  });

  it("rejects ER diagrams for shape conversion cleanly", () => {
    const res = parseMermaidToShapes(`erDiagram\n  USER ||--o{ BOARD : owns`);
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

  it("parses Mermaid sequenceDiagram into editable participant boxes, lifelines, arrows, notes, and frames", () => {
    const seq = `
      sequenceDiagram
        actor User
        participant API as Worker API
        participant DB as SQLite
        User->>API: POST /mcp
        loop Every Retry
          API->>API: Validate Token
          API-->>DB: Query State
        end
        Note over API,DB: Durable Object transaction
        DB-->>User: 200 OK
    `;
    const res = parseMermaidSequence(seq);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.kind).toBe("sequence");

    // 3 participants * 2 boxes (top + bottom) + 1 Note rectangle = 7 shape nodes
    const boxes = res.elements.filter((e) => e.type === "rectangle" || e.type === "ellipse");
    expect(boxes.filter((e) => e.id.endsWith("_top")).map((e) => e.id)).toEqual([
      "seq_User_top",
      "seq_API_top",
      "seq_DB_top",
    ]);
    expect(boxes.filter((e) => e.id.endsWith("_bot"))).toHaveLength(3);
    expect(boxes.some((e) => e.type === "ellipse" && e.label === "User")).toBe(true);
    expect(boxes.some((e) => e.type === "rectangle" && e.label === "Worker API")).toBe(true);
    expect(boxes.some((e) => e.id.startsWith("seq_note_") && e.label === "Durable Object transaction")).toBe(true);

    // Top participant boxes should not overlap
    const topBoxes = boxes.filter((e) => e.id.endsWith("_top"));
    for (let i = 0; i < topBoxes.length; i++) {
      for (let j = i + 1; j < topBoxes.length; j++) {
        expect(boundsIntersect(getElementBounds(topBoxes[i]!), getElementBounds(topBoxes[j]!))).toBe(false);
      }
    }

    // All sketch shapes should use hand font
    for (const b of topBoxes) {
      expect(b.fontFamily).toBe("hand");
    }

    // 3 bound lifelines + 4 message arrows
    const arrows = res.elements.filter((e) => e.type === "arrow");
    const lifelines = arrows.filter((a) => a.id.endsWith("_life"));
    expect(lifelines).toHaveLength(3);
    expect(lifelines[0]!.type === "arrow" && lifelines[0]!.startId).toBe("seq_User_top");
    expect(lifelines[0]!.type === "arrow" && lifelines[0]!.endId).toBe("seq_User_bot");

    const messages = arrows.filter((a) => a.id.startsWith("seq_msg_"));
    expect(messages).toHaveLength(4);
    expect(messages.some((m) => m.label === "POST /mcp" && m.type === "arrow" && !m.dashed)).toBe(true);
    expect(messages.some((m) => m.label === "Query State" && m.type === "arrow" && m.dashed)).toBe(true);
    expect(messages.some((m) => m.label === "Validate Token" && m.type === "arrow" && m.points.length === 4)).toBe(true);

    // Loop frame
    const frames = res.elements.filter((e) => e.type === "frame");
    expect(frames).toHaveLength(1);
    expect(frames[0]!.label).toBe("loop: Every Retry");
  });

  it("dispatches flowcharts and sequence diagrams via parseMermaidToShapes and rejects erDiagram", () => {
    const flow = parseMermaidToShapes("flowchart LR\n  A --> B");
    expect(flow.ok).toBe(true);
    if (flow.ok) expect(flow.kind).toBe("flowchart");

    const seq = parseMermaidToShapes("sequenceDiagram\n  A->>B: Hi");
    expect(seq.ok).toBe(true);
    if (seq.ok) expect(seq.kind).toBe("sequence");

    const er = parseMermaidToShapes("erDiagram\n  USER ||--o{ ORDER : places");
    expect(er.ok).toBe(false);
  });
});
