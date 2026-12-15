import { describe, expect, it } from "vitest";
import { type BoardSummary, defaultForkTitle } from "../shared/schema";
import { filterBoards } from "../src/ui/board-picker";

const BOARDS: BoardSummary[] = [
  {
    id: "brd_arch123",
    title: "Cloudflare Architecture",
    shareToken: null,
    elementCount: 12,
    createdAt: 1000,
    updatedAt: 3000,
  },
  {
    id: "brd_seq456",
    title: "Auth Sequence",
    shareToken: "tok_1",
    elementCount: 4,
    createdAt: 1000,
    updatedAt: 2000,
  },
  {
    id: "brd_notes789",
    title: "Sprint Notes",
    shareToken: null,
    elementCount: 0,
    createdAt: 1000,
    updatedAt: 1500,
  },
];

describe("filterBoards", () => {
  it("returns all boards for empty or whitespace queries", () => {
    expect(filterBoards(BOARDS, "")).toEqual(BOARDS);
    expect(filterBoards(BOARDS, "   ")).toEqual(BOARDS);
  });

  it("matches titles case-insensitively with whitespace trimming", () => {
    expect(filterBoards(BOARDS, "  cloud  ")).toEqual([BOARDS[0]]);
    expect(filterBoards(BOARDS, "SEQUENCE")).toEqual([BOARDS[1]]);
  });

  it("matches board IDs as well as titles", () => {
    expect(filterBoards(BOARDS, "brd_notes")).toEqual([BOARDS[2]]);
  });

  it("returns empty array when no boards match", () => {
    expect(filterBoards(BOARDS, "nonexistent")).toEqual([]);
  });
});

describe("defaultForkTitle", () => {
  it("appends (Copy) and increments copy numbers", () => {
    expect(defaultForkTitle("Architecture")).toBe("Architecture (Copy)");
    expect(defaultForkTitle("Architecture (Copy)")).toBe("Architecture (Copy 2)");
    expect(defaultForkTitle("Architecture (Copy 2)")).toBe("Architecture (Copy 3)");
  });

  it("falls back to Untitled Board on empty/whitespace and clamps to 160 chars", () => {
    expect(defaultForkTitle("   ")).toBe("Untitled Board (Copy)");
    const longTitle = "A".repeat(160);
    const forked = defaultForkTitle(longTitle);
    expect(forked.length).toBeLessThanOrEqual(160);
    expect(forked.endsWith(" (Copy)")).toBe(true);
  });
});
