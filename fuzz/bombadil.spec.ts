import { always } from "@antithesishq/bombadil";
import {
  actions,
  extract,
  registerCustomAction,
  weighted,
  type State,
} from "@antithesishq/bombadil/browser";
import {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults";
import { clicks, inputs, scroll, waitOnce } from "@antithesishq/bombadil/browser/defaults/actions";

export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
};

type UiSnapshot = {
  isAuthScreen: boolean;
  isWorkspaceReady: boolean;
  modalOpen: boolean;
  hasHorizontalOverflow: boolean;
  hasLegacyBoardsButton: boolean;
  pickerModalHealthy: boolean;
  mermaidEditParityOk: boolean;
  canvasValid: boolean;
  mermaidCardsValid: boolean;
  canvasCenter: { x: number; y: number } | null;
  hasMermaidCard: boolean;
};

const uiState = extract((state: State): UiSnapshot => {
  const doc = state.document;
  const win = state.window;

  const isAuthScreen = doc.querySelector('input[aria-label="Access token"]') !== null;
  const isWorkspaceReady = doc.querySelector(".top-bar") !== null;
  const modalOpen = doc.querySelector(".backdrop") !== null;
  const hasHorizontalOverflow = doc.documentElement.scrollWidth > win.innerWidth + 1;

  const hasLegacyBoardsButton = Array.from(doc.querySelectorAll(".top-bar button")).some(
    (btn) => btn.textContent?.trim() === "Boards",
  );

  const pickerModal = doc.querySelector(".picker-modal");
  const pickerInput = pickerModal?.querySelector<HTMLInputElement>(".picker-input") ?? null;
  const pickerModalHealthy = !pickerModal || (pickerInput !== null && !pickerInput.disabled);

  let mermaidEditParityOk = true;
  const mermaidDialog = doc.querySelector('[role="dialog"][aria-label="Mermaid diagram"]');
  if (mermaidDialog) {
    const heading = mermaidDialog.querySelector("h3")?.textContent?.trim();
    const textarea = mermaidDialog.querySelector<HTMLTextAreaElement>("textarea");
    const previewErr = mermaidDialog.querySelector(".mermaid-preview .error-text");
    const convertBtn = Array.from(mermaidDialog.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.trim() === "Convert to editable shapes",
    );
    const code = textarea?.value.trim() ?? "";
    const isConvertibleKind =
      /^(flowchart|graph)\b/i.test(code) || /^sequenceDiagram\b/i.test(code);
    if (heading === "Edit Mermaid Block" && isConvertibleKind && !previewErr) {
      mermaidEditParityOk = Boolean(convertBtn && !convertBtn.disabled);
    }
  }

  const canvas = doc.querySelector<HTMLCanvasElement>(".canvas-el");
  const canvasValid = !canvas || (canvas.width > 0 && canvas.height > 0);
  const canvasRect = canvas?.getBoundingClientRect();
  const canvasCenter =
    canvasRect && canvasRect.width > 120 && canvasRect.height > 120
      ? {
          x: Math.round(canvasRect.left + canvasRect.width * 0.45),
          y: Math.round(canvasRect.top + canvasRect.height * 0.45),
        }
      : null;

  const mermaidCards = Array.from(doc.querySelectorAll<HTMLElement>(".mermaid-card"));
  const mermaidCardsValid = mermaidCards.every((card) => !card.style.cssText.includes("NaN"));
  const hasMermaidCard = mermaidCards.length > 0;

  return {
    isAuthScreen,
    isWorkspaceReady,
    modalOpen,
    hasHorizontalOverflow,
    hasLegacyBoardsButton,
    pickerModalHealthy,
    mermaidEditParityOk,
    canvasValid,
    mermaidCardsValid,
    canvasCenter,
    hasMermaidCard,
  };
});

export const no_horizontal_overflow = always(() => !uiState.current.hasHorizontalOverflow);
export const no_legacy_boards_button = always(() => !uiState.current.hasLegacyBoardsButton);
export const picker_modal_healthy = always(() => uiState.current.pickerModalHealthy);
export const mermaid_edit_convert_enabled = always(() => uiState.current.mermaidEditParityOk);
export const canvas_dimensions_valid = always(() => uiState.current.canvasValid);
export const mermaid_cards_finite = always(() => uiState.current.mermaidCardsValid);

const signInAction = registerCustomAction("signInWithDevToken", async (document) => {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Access token"]');
  const form = input?.closest("form");
  if (!input || !form) return;
  input.value = "dev-local-token";
  form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
});

const toggleCtrlKAction = registerCustomAction("toggleBoardPicker", async (_document, window) => {
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }),
  );
});

const dispatchKeyAction = registerCustomAction(
  "dispatchKey",
  async (document, window, key: string, ctrlKey: boolean, shiftKey: boolean) => {
    const target = document.activeElement ?? window;
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, ctrlKey, shiftKey, bubbles: true, cancelable: true }),
    );
  },
);

const doubleClickMermaidAction = registerCustomAction("doubleClickMermaid", async (document) => {
  const canvas = document.querySelector<HTMLCanvasElement>(".canvas-el");
  const card = document.querySelector<HTMLElement>(".mermaid-card");
  if (!canvas || !card) return;
  const rect = card.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  canvas.dispatchEvent(
    new MouseEvent("dblclick", {
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      bubbles: true,
    }),
  );
});

const canvasDragActions = actions(() => {
  const c = uiState.current.canvasCenter;
  if (!c || uiState.current.modalOpen) return [];
  return [
    {
      MouseDrag: {
        from: { x: c.x - 60, y: c.y - 40 },
        to: { x: c.x + 80, y: c.y + 50 },
        steps: [4, 10] as [number, number],
        delayMillis: [8, 20] as [number, number],
      },
    },
  ];
});

const safeClicks = clicks.filter((action) => {
  if (typeof action !== "object" || !("Click" in action)) return true;
  const fp = action.Click.fingerprint;
  return fp.accessibleName !== "Sign out" && fp.textContent !== "Sign out";
});

const zdrawShortcuts = actions(() => [
  toggleCtrlKAction(),
  dispatchKeyAction("Escape", false, false),
  dispatchKeyAction("ArrowDown", false, false),
  dispatchKeyAction("ArrowUp", false, false),
  dispatchKeyAction("Enter", false, false),
  dispatchKeyAction("z", true, false),
  dispatchKeyAction("z", true, true),
]);

const mermaidDoubleClick = actions(() => [doubleClickMermaidAction()]).when(
  () => !uiState.current.modalOpen && uiState.current.hasMermaidCard,
);

const canvasInteractions = weighted([
  [2, canvasDragActions],
  [2, mermaidDoubleClick],
]);

export const authActions = actions(() => [signInAction()]).when(() => uiState.current.isAuthScreen);

export const loadingWait = waitOnce.when(
  () => !uiState.current.isAuthScreen && !uiState.current.isWorkspaceReady,
);

export const workspaceActions = weighted([
  [4, safeClicks],
  [2, inputs],
  [2, zdrawShortcuts],
  [2, canvasInteractions],
  [1, scroll],
]).when(() => uiState.current.isWorkspaceReady);
