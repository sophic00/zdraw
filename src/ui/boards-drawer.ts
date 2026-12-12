import type { Store } from "../state";
import { h } from "./dom";
import { icons } from "./icons";

export function renderBoardsDrawer(store: Store): HTMLElement | null {
  const st = store.state;
  if (!st.drawerOpen || st.mode !== "owner") return null;

  const backdrop = h(
    "div",
    {
      className: "backdrop",
      onClick: (e: MouseEvent) => {
        if (e.target === backdrop) store.setState({ drawerOpen: false });
      },
    },
    h(
      "aside",
      { className: "drawer", role: "dialog", "aria-label": "Boards" },
      h(
        "div",
        { className: "drawer-header" },
        h("h3", null, "Boards"),
        h(
          "div",
          { style: "display:flex;gap:4px;align-items:center;" },
          h(
            "button",
            {
              className: "btn btn-primary",
              onClick: () => void store.createBoard("Untitled Board"),
            },
            icons.plus(),
            "New",
          ),
          h(
            "button",
            {
              className: "btn btn-icon",
              "aria-label": "Close boards drawer",
              onClick: () => store.setState({ drawerOpen: false }),
            },
            icons.close(),
          ),
        ),
      ),
      h(
        "div",
        { className: "drawer-list" },
        ...st.boards.map((b) => {
          const active = st.board?.id === b.id;
          return h(
            "div",
            {
              className: `board-item${active ? " active" : ""}`,
              onClick: () => {
                void store.openBoard(b.id);
                store.setState({ drawerOpen: false });
              },
            },
            h(
              "div",
              { className: "board-item-info" },
              h("div", { className: "board-item-title" }, b.title),
              h(
                "div",
                { className: "board-item-meta" },
                `${b.elementCount} item${b.elementCount === 1 ? "" : "s"} · ${new Date(b.updatedAt).toLocaleDateString()}`,
              ),
            ),
            h(
              "button",
              {
                className: "btn btn-icon btn-danger",
                title: "Delete board",
                "aria-label": `Delete ${b.title}`,
                onClick: (e: MouseEvent) => {
                  e.stopPropagation();
                  void store.deleteBoard(b.id);
                },
              },
              icons.trash(),
            ),
          );
        }),
      ),
    ),
  );

  return backdrop;
}
