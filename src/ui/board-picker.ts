import type { BoardSummary } from "../../shared/schema";
import type { Store } from "../state";
import { clear, h } from "./dom";
import { icons } from "./icons";

export function filterBoards(boards: readonly BoardSummary[], query: string): BoardSummary[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...boards];
  return boards.filter(
    (b) => b.title.toLowerCase().includes(q) || b.id.toLowerCase().includes(q),
  );
}

let sessionOpen = false;
let savedQuery = "";
let savedIndex = 0;
let savedSelStart: number | null = null;
let savedSelEnd: number | null = null;

export function resetBoardPickerSession(): void {
  sessionOpen = false;
  savedQuery = "";
  savedIndex = 0;
  savedSelStart = null;
  savedSelEnd = null;
}

type PickerEntry =
  | { kind: "board"; board: BoardSummary }
  | { kind: "create"; title: string; label: string };

export function renderBoardPicker(store: Store): HTMLElement {
  const st = store.state;

  if (!sessionOpen) {
    sessionOpen = true;
    savedIndex = st.boards.length > 1 && st.boards[0]?.id === st.board?.id ? 1 : 0;
  }

  const searchInput = h("input", {
    className: "picker-input",
    type: "text",
    placeholder: "Switch board or type a name to create...",
    "aria-label": "Search boards",
  });
  searchInput.value = savedQuery;

  const listEl = h("div", { className: "picker-list", role: "listbox", "aria-label": "Boards" });
  let entries: PickerEntry[] = [];

  function buildEntries(query: string): PickerEntry[] {
    const filtered = filterBoards(store.state.boards, query);
    const result: PickerEntry[] = filtered.map((board) => ({ kind: "board", board }));
    const trimmed = query.trim();
    const candidateTitle = trimmed.slice(0, 160);
    const canCreateNamed =
      candidateTitle.length > 0 &&
      !store.state.boards.some((b) => b.title.trim().toLowerCase() === candidateTitle.toLowerCase());
    result.push({
      kind: "create",
      title: canCreateNamed ? candidateTitle : "Untitled Board",
      label: canCreateNamed ? `Create "${candidateTitle}"` : "New board",
    });
    return result;
  }

  function activateEntry(entry: PickerEntry): void {
    const onErr = (err: unknown) => {
      store.showToast(err instanceof Error ? err.message : "Board action failed");
    };
    if (entry.kind === "board") {
      if (entry.board.id !== store.state.board?.id) {
        void store.openBoard(entry.board.id).catch(onErr);
      }
      store.setState({ modal: null });
      return;
    }
    void store.createBoard(entry.title).catch(onErr);
  }

  function updateSelection(nextIndex: number, scroll = true): void {
    savedIndex = ((nextIndex % entries.length) + entries.length) % entries.length;
    const rows = listEl.querySelectorAll<HTMLElement>(".picker-item");
    rows.forEach((row, idx) => {
      const selected = idx === savedIndex;
      row.classList.toggle("selected", selected);
      row.setAttribute("aria-selected", selected ? "true" : "false");
      if (selected && scroll) {
        row.scrollIntoView({ block: "nearest" });
      }
    });
  }

  function renderList(): void {
    clear(listEl);
    entries = buildEntries(searchInput.value);
    if (savedIndex >= entries.length) {
      savedIndex = entries.length - 1;
    }

    const currentBoardId = store.state.board?.id;
    entries.forEach((entry, idx) => {
      const isSelected = idx === savedIndex;
      if (entry.kind === "board") {
        const b = entry.board;
        const isCurrent = b.id === currentBoardId;
        const row = h(
          "div",
          {
            className: `picker-item${isSelected ? " selected" : ""}${isCurrent ? " current" : ""}`,
            role: "option",
            "aria-selected": isSelected ? "true" : "false",
            onMouseEnter: () => updateSelection(idx, false),
            onClick: () => activateEntry(entry),
          },
          h(
            "div",
            { className: "picker-item-main" },
            h(
              "div",
              { className: "picker-item-title-row" },
              icons.boards(),
              h("span", { className: "picker-item-title" }, b.title),
              isCurrent && h("span", { className: "picker-badge" }, "Current"),
            ),
            h(
              "div",
              { className: "picker-item-meta" },
              `${b.elementCount} item${b.elementCount === 1 ? "" : "s"} · ${new Date(b.updatedAt).toLocaleDateString()}`,
            ),
          ),
          h(
            "div",
            { className: "picker-item-actions" },
            h(
              "button",
              {
                className: "btn btn-icon picker-action",
                title: "Fork board",
                "aria-label": `Fork ${b.title}`,
                onClick: (e: MouseEvent) => {
                  e.stopPropagation();
                  void store.forkBoard(b.id).catch((err) => {
                    store.showToast(err instanceof Error ? err.message : "Failed to fork board");
                  });
                },
              },
              icons.fork(),
            ),
            h(
              "button",
              {
                className: "btn btn-icon btn-danger picker-action",
                title: "Delete board",
                "aria-label": `Delete ${b.title}`,
                onClick: (e: MouseEvent) => {
                  e.stopPropagation();
                  void store.deleteBoard(b.id).catch((err) => {
                    store.showToast(err instanceof Error ? err.message : "Failed to delete board");
                  });
                },
              },
              icons.trash(),
            ),
          ),
        );
        listEl.appendChild(row);
      } else {
        const row = h(
          "div",
          {
            className: `picker-item picker-create${isSelected ? " selected" : ""}`,
            role: "option",
            "aria-selected": isSelected ? "true" : "false",
            onMouseEnter: () => updateSelection(idx, false),
            onClick: () => activateEntry(entry),
          },
          h(
            "div",
            { className: "picker-item-title-row" },
            icons.plus(),
            h("span", { className: "picker-item-title" }, entry.label),
          ),
        );
        listEl.appendChild(row);
      }
    });
  }

  searchInput.addEventListener("input", () => {
    savedQuery = searchInput.value;
    savedSelStart = searchInput.selectionStart;
    savedSelEnd = searchInput.selectionEnd;
    savedIndex = 0;
    renderList();
  });

  searchInput.addEventListener("select", () => {
    savedSelStart = searchInput.selectionStart;
    savedSelEnd = searchInput.selectionEnd;
  });

  searchInput.addEventListener("keydown", (e: KeyboardEvent) => {
    const isCtrlN = e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "n";
    const isCtrlP = e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "p";
    if (e.key === "ArrowDown" || isCtrlN) {
      e.preventDefault();
      updateSelection(savedIndex + 1);
      return;
    }
    if (e.key === "ArrowUp" || isCtrlP) {
      e.preventDefault();
      updateSelection(savedIndex - 1);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const target = entries[savedIndex];
      if (target) activateEntry(target);
    }
  });

  renderList();

  requestAnimationFrame(() => {
    if (!searchInput.isConnected) return;
    searchInput.focus();
    if (savedSelStart !== null && savedSelEnd !== null) {
      searchInput.setSelectionRange(savedSelStart, savedSelEnd);
    }
  });

  const boardCount = st.boards.length;
  const modal = h(
    "div",
    { className: "picker-modal", role: "dialog", "aria-label": "Switch board" },
    h(
      "div",
      { className: "picker-search" },
      icons.search(),
      searchInput,
      h("kbd", { className: "picker-kbd" }, "Esc"),
    ),
    listEl,
    h(
      "div",
      { className: "picker-foot" },
      h(
        "div",
        { className: "picker-hints" },
        h("span", null, h("kbd", { className: "picker-kbd" }, "↑↓"), " Navigate"),
        h("span", null, h("kbd", { className: "picker-kbd" }, "↵"), " Open"),
        h("span", null, h("kbd", { className: "picker-kbd" }, "Esc"), " Close"),
      ),
      h("span", null, `${boardCount} board${boardCount === 1 ? "" : "s"}`),
    ),
  );

  const backdrop = h(
    "div",
    {
      className: "backdrop picker-backdrop",
      onClick: (e: MouseEvent) => {
        if (e.target === backdrop) {
          store.setState({ modal: null });
        }
      },
    },
    modal,
  );

  return backdrop;
}
