import { render as renderPele } from "pele";
import { exportBoardToSvg } from "../../shared/exportSvg";
import { seedFromId, type BoardSnapshot } from "../../shared/schema";
import { inlinePeleThemeVars, sketchifyMermaidSvg } from "../canvas/rough-svg";

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeFilename(title: string, ext: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `${slug || "zdraw-board"}.${ext}`;
}

function makeMermaidRenderer(theme: "light" | "dark") {
  return (code: string) => {
    try {
      const res = renderPele(code);
      const sketched = sketchifyMermaidSvg(res.svg, seedFromId(code));
      return {
        svg: inlinePeleThemeVars(sketched, theme),
        width: res.width + 16,
        height: res.height + 16,
      };
    } catch {
      return null;
    }
  };
}

let cachedFontCssPromise: Promise<string | undefined> | null = null;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function loadExcalifontCss(): Promise<string | undefined> {
  if (!cachedFontCssPromise) {
    cachedFontCssPromise = (async () => {
      try {
        const res = await fetch("/fonts/Excalifont-Regular.woff2");
        if (!res.ok) return undefined;
        const b64 = arrayBufferToBase64(await res.arrayBuffer());
        return `@font-face{font-family:'Excalifont';src:url('data:font/woff2;base64,${b64}') format('woff2');font-weight:400;font-style:normal;}`;
      } catch {
        return undefined;
      }
    })();
  }
  return cachedFontCssPromise;
}

async function renderBoardSvg(board: BoardSnapshot, theme: "light" | "dark"): Promise<string> {
  const needsHandFont = board.elements.some((el) => el.fontFamily === "hand" || el.type === "mermaid");
  const embeddedFontCss = needsHandFont ? await loadExcalifontCss() : undefined;
  return exportBoardToSvg(board, {
    theme,
    embeddedFontCss,
    renderMermaid: makeMermaidRenderer(theme),
  });
}

export function exportJson(board: BoardSnapshot): void {
  const json = JSON.stringify(board, null, 2);
  downloadBlob(new Blob([json], { type: "application/json" }), safeFilename(board.title, "json"));
}

export async function exportSvg(board: BoardSnapshot, theme: "light" | "dark"): Promise<void> {
  const svg = await renderBoardSvg(board, theme);
  downloadBlob(new Blob([svg], { type: "image/svg+xml" }), safeFilename(board.title, "svg"));
}

export async function exportPng(board: BoardSnapshot, theme: "light" | "dark"): Promise<void> {
  const svg = await renderBoardSvg(board, theme);

  const img = new Image();
  const svgBlob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);

  await new Promise<void>((resolve, reject) => {
    img.onload = () => {
      const scale = 2;
      const canvas = document.createElement("canvas");
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Canvas context unavailable"));
        return;
      }
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      canvas.toBlob((pngBlob) => {
        if (pngBlob) {
          downloadBlob(pngBlob, safeFilename(board.title, "png"));
          resolve();
        } else {
          reject(new Error("PNG encoding failed"));
        }
      }, "image/png");
    };
    img.onerror = () => reject(new Error("Failed to rasterize SVG"));
    img.src = url;
  }).finally(() => {
    URL.revokeObjectURL(url);
  });
}
