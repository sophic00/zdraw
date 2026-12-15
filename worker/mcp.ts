import { z } from "zod";
import { getSceneBounds } from "../shared/geometry";
import { layoutDiagram } from "../shared/layout";
import { buildMermaidImportElements } from "../shared/mermaid";
import { validatePatchOp, type BoardOp } from "../shared/ops";
import {
  ArrowRoutingSchema,
  createElement,
  FillStyleSchema,
  FontFamilySchema,
  type CanvasElement,
  type PartialElementInput,
} from "../shared/schema";
import type { BoardStore } from "./store";

const DrawElementInputSchema = z.object({
  id: z.string().min(1).max(128).optional().describe("Optional stable ID for idempotent updates"),
  type: z.enum([
    "rectangle",
    "ellipse",
    "diamond",
    "frame",
    "text",
    "arrow",
    "freedraw",
    "mermaid",
  ]),
  x: z.number().finite().default(100),
  y: z.number().finite().default(100),
  width: z.number().finite().min(0).optional(),
  height: z.number().finite().min(0).optional(),
  label: z.string().max(4000).optional(),
  text: z.string().max(8000).optional().describe("Required when type is 'text'"),
  code: z.string().max(32000).optional().describe("Required when type is 'mermaid'"),
  points: z
    .array(z.tuple([z.number().finite(), z.number().finite()]))
    .optional()
    .describe("Relative points for 'arrow' or 'freedraw'"),
  startId: z.string().optional().describe("For arrow: source element ID"),
  endId: z.string().optional().describe("For arrow: target element ID"),
  startArrow: z.enum(["none", "arrow"]).optional(),
  endArrow: z.enum(["none", "arrow"]).optional(),
  dashed: z.boolean().optional(),
  routing: ArrowRoutingSchema.optional(),
  rounded: z.boolean().optional(),
  align: z.enum(["left", "center", "right"]).optional(),
  stroke: z.string().optional(),
  fill: z.string().optional(),
  fillStyle: FillStyleSchema.optional(),
  strokeWidth: z.number().finite().min(0.5).max(16).optional(),
  roughness: z.number().finite().min(0).max(4).optional(),
  opacity: z.number().finite().min(0).max(1).optional(),
  zIndex: z.number().finite().optional(),
  fontSize: z.number().finite().min(8).max(96).optional(),
  fontFamily: FontFamilySchema.optional(),
});

const ListBoardsArgs = z.object({});

const CreateBoardArgs = z.object({
  title: z.string().min(1).max(160).default("Untitled Board"),
});

const ForkBoardArgs = z.object({
  boardId: z.string().min(1).describe("ID of the existing board to copy"),
  title: z.string().trim().min(1).max(160).optional().describe("Optional title for the forked board"),
});

const GetBoardArgs = z.object({
  boardId: z.string().min(1),
});

const DrawElementsArgs = z.object({
  boardId: z.string().min(1),
  elements: z.array(DrawElementInputSchema).min(1).max(500),
  replace: z.boolean().default(false).describe("If true, replaces existing board elements"),
});

const ConnectElementsArgs = z.object({
  boardId: z.string().min(1),
  connections: z
    .array(
      z.object({
        id: z.string().min(1).max(128).optional(),
        from: z.string().min(1).describe("Source element ID"),
        to: z.string().min(1).describe("Target element ID"),
        label: z.string().max(240).optional(),
        dashed: z.boolean().default(false),
        routing: ArrowRoutingSchema.default("straight"),
        stroke: z.string().default("#475569"),
      }),
    )
    .min(1)
    .max(200),
});

const LayoutDiagramArgs = z.object({
  boardId: z.string().min(1),
  nodes: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        label: z.string().min(1).max(1000),
        type: z.enum(["rectangle", "ellipse", "diamond"]).default("rectangle"),
        group: z.string().max(120).optional().describe("Optional group name rendered as a frame"),
        stroke: z.string().optional(),
        fill: z.string().optional(),
      }),
    )
    .min(1)
    .max(200),
  edges: z
    .array(
      z.object({
        from: z.string().min(1),
        to: z.string().min(1),
        label: z.string().max(240).optional(),
        dashed: z.boolean().optional(),
        routing: ArrowRoutingSchema.optional(),
      }),
    )
    .max(400)
    .default([]),
  direction: z.enum(["LR", "TB"]).default("LR"),
  origin: z
    .object({
      x: z.number().finite().default(100),
      y: z.number().finite().default(100),
    })
    .optional(),
  style: z.enum(["sketch", "crisp"]).default("sketch"),
  replace: z.boolean().default(true).describe("Replace current elements (default true)"),
});

const ImportMermaidArgs = z.object({
  boardId: z.string().min(1),
  code: z.string().min(1).max(32000),
  mode: z
    .enum(["shapes", "block"])
    .default("shapes")
    .describe("'shapes' converts flowcharts and sequence diagrams into native editable canvas shapes; 'block' embeds a live Pele SVG diagram for any Mermaid type"),
  x: z.number().finite().default(100),
  y: z.number().finite().default(100),
  replace: z.boolean().default(false),
});

const UpdateElementsArgs = z.object({
  boardId: z.string().min(1),
  updates: z
    .array(
      z.object({
        id: z.string().min(1),
        changes: z.record(z.string(), z.unknown()),
      }),
    )
    .min(1)
    .max(200),
});

const DeleteElementsArgs = z.object({
  boardId: z.string().min(1),
  ids: z.array(z.string().min(1)).min(1).max(500),
});

const ClearBoardArgs = z.object({
  boardId: z.string().min(1),
});

interface ToolDef {
  name: string;
  description: string;
  schema: z.ZodType;
  run: (args: unknown, store: BoardStore, originUrl: string) => Promise<unknown>;
}

function toInputSchemaJson(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

function buildElementFromToolInput(
  raw: z.infer<typeof DrawElementInputSchema>,
): CanvasElement {
  if (raw.type === "text") {
    return createElement({
      ...(raw as PartialElementInput),
      type: "text",
      text: raw.text ?? raw.label ?? "Text",
    });
  }
  if (raw.type === "mermaid") {
    if (!raw.code) {
      throw new Error("mermaid element requires 'code'");
    }
    return createElement({
      ...(raw as PartialElementInput),
      type: "mermaid",
      code: raw.code,
    });
  }
  if (raw.type === "freedraw") {
    if (!raw.points || raw.points.length === 0) {
      throw new Error("freedraw element requires non-empty 'points'");
    }
    return createElement({
      ...(raw as PartialElementInput),
      type: "freedraw",
      points: raw.points,
    });
  }
  return createElement(raw as PartialElementInput);
}

const TOOLS: ToolDef[] = [
  {
    name: "list_boards",
    description: "List all zdraw boards with IDs, titles, element counts, and timestamps.",
    schema: ListBoardsArgs,
    async run(_args, store) {
      const boards = await store.listBoards();
      return { boards };
    },
  },
  {
    name: "create_board",
    description: "Create a new empty zdraw board and return its boardId and URL.",
    schema: CreateBoardArgs,
    async run(raw, store, originUrl) {
      const args = CreateBoardArgs.parse(raw ?? {});
      const board = await store.createBoard(args.title);
      return {
        boardId: board.id,
        title: board.title,
        url: `${originUrl}/?board=${encodeURIComponent(board.id)}`,
      };
    },
  },
  {
    name: "fork_board",
    description: "Fork (duplicate) an existing zdraw board into a new independent board with all elements copied.",
    schema: ForkBoardArgs,
    async run(raw, store, originUrl) {
      const args = ForkBoardArgs.parse(raw);
      const board = await store.forkBoard(args.boardId, args.title);
      if (!board) throw new Error(`Board '${args.boardId}' not found`);
      return {
        boardId: board.id,
        sourceBoardId: args.boardId,
        title: board.title,
        elementCount: board.elements.length,
        url: `${originUrl}/?board=${encodeURIComponent(board.id)}`,
      };
    },
  },
  {
    name: "get_board",
    description: "Fetch the current elements, bounds, and metadata of a board.",
    schema: GetBoardArgs,
    async run(raw, store) {
      const args = GetBoardArgs.parse(raw);
      const board = await store.getBoard(args.boardId);
      if (!board) throw new Error(`Board '${args.boardId}' not found`);
      return {
        boardId: board.id,
        title: board.title,
        version: board.version,
        background: board.background,
        elementCount: board.elements.length,
        bounds: getSceneBounds(board.elements),
        elements: board.elements,
      };
    },
  },
  {
    name: "draw_elements",
    description:
      "Create or upsert shapes, text, frames, arrows, freedraw strokes, or Mermaid blocks on a board. Updates stream live to connected browsers.",
    schema: DrawElementsArgs,
    async run(raw, store) {
      const args = DrawElementsArgs.parse(raw);
      const elements = args.elements.map(buildElementFromToolInput);
      const op: BoardOp = { op: args.replace ? "replace_all" : "upsert", elements };
      const updated = await store.applyOps(args.boardId, [op], "agent");
      if (!updated) throw new Error(`Board '${args.boardId}' not found`);
      return {
        boardId: updated.id,
        version: updated.version,
        elementIds: elements.map((e) => e.id),
        totalElements: updated.elements.length,
      };
    },
  },
  {
    name: "connect_elements",
    description:
      "Draw bound arrows connecting existing elements on a board by element ID. Arrows automatically snap to shape borders.",
    schema: ConnectElementsArgs,
    async run(raw, store) {
      const args = ConnectElementsArgs.parse(raw);
      const existing = await store.getBoard(args.boardId);
      if (!existing) throw new Error(`Board '${args.boardId}' not found`);
      const byId = new Map(existing.elements.map((e) => [e.id, e]));

      const arrows: CanvasElement[] = [];
      for (const conn of args.connections) {
        const fromEl = byId.get(conn.from);
        const toEl = byId.get(conn.to);
        if (!fromEl || !toEl) {
          throw new Error(
            `Cannot connect '${conn.from}' -> '${conn.to}': missing element ID(s)`,
          );
        }
        const sx = fromEl.x + fromEl.width / 2;
        const sy = fromEl.y + fromEl.height / 2;
        const tx = toEl.x + toEl.width / 2;
        const ty = toEl.y + toEl.height / 2;
        arrows.push(
          createElement({
            id: conn.id,
            type: "arrow",
            x: sx,
            y: sy,
            points: [
              [0, 0],
              [tx - sx, ty - sy],
            ],
            startId: conn.from,
            endId: conn.to,
            label: conn.label,
            dashed: conn.dashed,
            routing: conn.routing,
            stroke: conn.stroke,
          }),
        );
      }

      const updated = await store.applyOps(
        args.boardId,
        [{ op: "upsert", elements: arrows }],
        "agent",
      );
      if (!updated) throw new Error(`Board '${args.boardId}' not found`);
      return {
        boardId: updated.id,
        version: updated.version,
        arrowIds: arrows.map((a) => a.id),
      };
    },
  },
  {
    name: "layout_diagram",
    description:
      "Automatically lay out a clean architecture or flow diagram from nodes, edges, and optional group frames, then push it live to the board.",
    schema: LayoutDiagramArgs,
    async run(raw, store) {
      const args = LayoutDiagramArgs.parse(raw);
      const elements = layoutDiagram({
        nodes: args.nodes,
        edges: args.edges,
        direction: args.direction,
        origin: args.origin,
        style: args.style,
      });
      const op: BoardOp = { op: args.replace ? "replace_all" : "upsert", elements };
      const updated = await store.applyOps(args.boardId, [op], "agent");
      if (!updated) throw new Error(`Board '${args.boardId}' not found`);
      return {
        boardId: updated.id,
        version: updated.version,
        createdCount: elements.length,
        bounds: getSceneBounds(updated.elements),
      };
    },
  },
  {
    name: "import_mermaid",
    description:
      "Import Mermaid diagram code onto a board. Use mode='shapes' to convert flowcharts or sequence diagrams into native editable shapes, or mode='block' to embed any Mermaid diagram type (ER, gantt, state, etc.) rendered by Pele.",
    schema: ImportMermaidArgs,
    async run(raw, store) {
      const args = ImportMermaidArgs.parse(raw);
      const existing = await store.getBoard(args.boardId);
      if (!existing) throw new Error(`Board '${args.boardId}' not found`);

      const existingIds = args.replace
        ? undefined
        : new Set(existing.elements.map((e) => e.id));
      const built = buildMermaidImportElements(args.code, {
        mode: args.mode,
        origin: { x: args.x, y: args.y },
        existingIds,
      });
      if (!built.ok) {
        throw new Error(built.error);
      }

      const op: BoardOp = { op: args.replace ? "replace_all" : "upsert", elements: built.elements };
      const updated = await store.applyOps(args.boardId, [op], "agent");
      if (!updated) throw new Error(`Board '${args.boardId}' not found`);
      return {
        boardId: updated.id,
        version: updated.version,
        mode: args.mode,
        elementIds: built.elements.map((e) => e.id),
      };
    },
  },
  {
    name: "update_elements",
    description: "Patch properties (position, size, label, colors, etc.) of existing elements by ID.",
    schema: UpdateElementsArgs,
    async run(raw, store) {
      const args = UpdateElementsArgs.parse(raw);
      const existing = await store.getBoard(args.boardId);
      if (!existing) throw new Error(`Board '${args.boardId}' not found`);

      const workingMap = new Map(existing.elements.map((e) => [e.id, e]));
      const validOps: BoardOp[] = [];
      const updatedIds: string[] = [];
      const notFound: string[] = [];
      const invalid: Array<{ id: string; error: string }> = [];

      for (const u of args.updates) {
        const res = validatePatchOp(workingMap.get(u.id), u);
        if (res.ok) {
          workingMap.set(u.id, res.element);
          validOps.push({ op: "patch", id: u.id, changes: u.changes });
          updatedIds.push(u.id);
        } else if (res.reason === "not_found") {
          notFound.push(u.id);
        } else {
          invalid.push({ id: u.id, error: res.error });
        }
      }

      if (validOps.length === 0) {
        const details: string[] = [];
        if (notFound.length > 0) details.push(`not found: ${notFound.join(", ")}`);
        if (invalid.length > 0) {
          details.push(
            `invalid: ${invalid.map((item) => `${item.id} (${item.error})`).join("; ")}`,
          );
        }
        throw new Error(`No elements updated (${details.join("; ")})`);
      }

      const updated = await store.applyOps(args.boardId, validOps, "agent");
      if (!updated) throw new Error(`Board '${args.boardId}' not found`);
      return {
        boardId: updated.id,
        version: updated.version,
        updatedCount: validOps.length,
        updatedIds,
        ...(notFound.length > 0 ? { notFound } : {}),
        ...(invalid.length > 0 ? { invalid } : {}),
      };
    },
  },
  {
    name: "delete_elements",
    description: "Delete elements from a board by ID. Bound arrows automatically unbind cleanly.",
    schema: DeleteElementsArgs,
    async run(raw, store) {
      const args = DeleteElementsArgs.parse(raw);
      const updated = await store.applyOps(
        args.boardId,
        [{ op: "delete", ids: args.ids }],
        "agent",
      );
      if (!updated) throw new Error(`Board '${args.boardId}' not found`);
      return {
        boardId: updated.id,
        version: updated.version,
        remainingElements: updated.elements.length,
      };
    },
  },
  {
    name: "clear_board",
    description: "Remove all elements from a board.",
    schema: ClearBoardArgs,
    async run(raw, store) {
      const args = ClearBoardArgs.parse(raw);
      const updated = await store.applyOps(
        args.boardId,
        [{ op: "replace_all", elements: [] }],
        "agent",
      );
      if (!updated) throw new Error(`Board '${args.boardId}' not found`);
      return {
        boardId: updated.id,
        version: updated.version,
        remainingElements: 0,
      };
    },
  },
];

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function jsonRpcResult(id: string | number | null | undefined, result: unknown): Response {
  return Response.json({
    jsonrpc: "2.0",
    id: id ?? null,
    result,
  });
}

function jsonRpcError(
  id: string | number | null | undefined,
  code: number,
  message: string,
  status = 200,
): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      id: id ?? null,
      error: { code, message },
    },
    { status },
  );
}

export async function handleMcpRequest(request: Request, store: BoardStore): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "POST" },
    });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonRpcError(null, -32700, "Parse error: invalid JSON", 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonRpcError(null, -32600, "Invalid Request", 400);
  }

  const req = body as JsonRpcRequest;
  const originUrl = new URL(request.url).origin;

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    return jsonRpcError(req.id, -32600, "Invalid JSON-RPC 2.0 request", 400);
  }

  // Notifications have no id (or notifications/*) -> 202 Accepted
  if (req.method === "notifications/initialized" || (req.id === undefined && req.method.startsWith("notifications/"))) {
    return new Response(null, { status: 202 });
  }

  switch (req.method) {
    case "initialize": {
      const clientVersion =
        typeof req.params?.protocolVersion === "string"
          ? req.params.protocolVersion
          : "2025-03-26";
      return jsonRpcResult(req.id, {
        protocolVersion: clientVersion,
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: {
          name: "zdraw",
          version: "0.1.0",
        },
      });
    }

    case "ping": {
      return jsonRpcResult(req.id, {});
    }

    case "tools/list": {
      return jsonRpcResult(req.id, {
        tools: TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: toInputSchemaJson(t.schema),
        })),
      });
    }

    case "tools/call": {
      const toolName = typeof req.params?.name === "string" ? req.params.name : "";
      const tool = TOOL_MAP.get(toolName);
      if (!tool) {
        return jsonRpcResult(req.id, {
          content: [{ type: "text", text: `Unknown tool: ${toolName}` }],
          isError: true,
        });
      }

      try {
        const result = await tool.run(req.params?.arguments ?? {}, store, originUrl);
        return jsonRpcResult(req.id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return jsonRpcResult(req.id, {
          content: [{ type: "text", text: message }],
          isError: true,
        });
      }
    }

    case "resources/list": {
      const boards = await store.listBoards();
      return jsonRpcResult(req.id, {
        resources: [
          {
            uri: "zdraw://boards",
            name: "All Boards",
            description: "Index of all zdraw boards",
            mimeType: "application/json",
          },
          ...boards.map((b) => ({
            uri: `zdraw://board/${b.id}`,
            name: b.title,
            description: `Board ${b.id} (${b.elementCount} elements)`,
            mimeType: "application/json",
          })),
        ],
      });
    }

    case "resources/read": {
      const uri = typeof req.params?.uri === "string" ? req.params.uri : "";
      if (uri === "zdraw://boards") {
        const boards = await store.listBoards();
        return jsonRpcResult(req.id, {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(boards, null, 2),
            },
          ],
        });
      }
      if (uri.startsWith("zdraw://board/")) {
        const boardId = uri.slice("zdraw://board/".length);
        const board = await store.getBoard(boardId);
        if (!board) {
          return jsonRpcError(req.id, -32002, `Resource not found: ${uri}`);
        }
        return jsonRpcResult(req.id, {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(board, null, 2),
            },
          ],
        });
      }
      return jsonRpcError(req.id, -32002, `Resource not found: ${uri}`);
    }

    default:
      return jsonRpcError(req.id, -32601, `Method not found: ${req.method}`);
  }
}
