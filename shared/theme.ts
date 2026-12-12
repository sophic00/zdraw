import type { FillStyle } from "./schema";

export type ThemeMode = "light" | "dark";

const DARK_STROKE_MAP: Record<string, string> = {
  "#0F172A": "#F2F2F2",
  "#475569": "#A3A3A3",
  "#94A3B8": "#6B706B",
  "#2563EB": "#60A5FA",
  "#0D9488": "#2DD4BF",
  "#D97706": "#FBBF24",
  "#E11D48": "#FB7185",
  "#7C3AED": "#A78BFA",
};

const LIGHT_HACHURE_FILL_MAP: Record<string, string> = {
  "#F1F5F9": "#CBD5E1",
  "#DBEAFE": "#93C5FD",
  "#CCFBF1": "#5EEAD4",
  "#FEF3C7": "#FCD34D",
  "#FFE4E6": "#FDA4AF",
  "#EDE9FE": "#C4B5FD",
};

const DARK_SOLID_FILL_MAP: Record<string, string> = {
  "#F1F5F9": "#1B1E1B",
  "#DBEAFE": "#162645",
  "#CCFBF1": "#10332F",
  "#FEF3C7": "#33250C",
  "#FFE4E6": "#38131E",
  "#EDE9FE": "#251942",
  "#FFFFFF": "#1B1E1B",
};

const DARK_HACHURE_FILL_MAP: Record<string, string> = {
  "#F1F5F9": "#363A36",
  "#DBEAFE": "#25467A",
  "#CCFBF1": "#185950",
  "#FEF3C7": "#664914",
  "#FFE4E6": "#6E2336",
  "#EDE9FE": "#493280",
  "#FFFFFF": "#363A36",
};

export const PELE_THEME_VARS: Record<
  ThemeMode,
  {
    bg: string;
    surface: string;
    surfaceAlt: string;
    fg: string;
    muted: string;
    border: string;
    line: string;
    accent: string;
  }
> = {
  light: {
    bg: "#FFFFFF",
    surface: "#CBD5E1",
    surfaceAlt: "#F1F5F9",
    fg: "#0F172A",
    muted: "#475569",
    border: "#1E293B",
    line: "#334155",
    accent: "#2563EB",
  },
  dark: {
    bg: "#111311",
    surface: "#2E322E",
    surfaceAlt: "#1A1C1A",
    fg: "#F2F2F2",
    muted: "#9A9E9A",
    border: "#D4D8D4",
    line: "#B5BAB5",
    accent: "#60A5FA",
  },
};

export function getCanvasBg(theme: ThemeMode): string {
  return theme === "dark" ? "#040804" : "#F8FAFC";
}

export function getSurfaceBg(theme: ThemeMode): string {
  return PELE_THEME_VARS[theme].bg;
}

export function getGridDotColor(theme: ThemeMode): string {
  return theme === "dark" ? "rgba(255, 255, 255, 0.14)" : "rgba(100, 116, 139, 0.26)";
}

export function getGridLineColor(theme: ThemeMode): string {
  return theme === "dark" ? "rgba(255, 255, 255, 0.07)" : "rgba(100, 116, 139, 0.12)";
}

export function getFrameDefaultFill(theme: ThemeMode): string {
  return theme === "dark" ? "rgba(255, 255, 255, 0.03)" : "rgba(37, 99, 235, 0.04)";
}

export function resolveStroke(color: string, theme: ThemeMode): string {
  if (theme === "dark") {
    return DARK_STROKE_MAP[color.toUpperCase()] ?? color;
  }
  return color;
}

export function resolveFill(color: string, fillStyle: FillStyle, theme: ThemeMode): string {
  if (color === "transparent" || color === "none") return "transparent";
  const upper = color.toUpperCase();
  if (theme === "dark") {
    if (fillStyle === "solid") {
      return DARK_SOLID_FILL_MAP[upper] ?? color;
    }
    return DARK_HACHURE_FILL_MAP[upper] ?? color;
  }
  if (fillStyle !== "solid") {
    return LIGHT_HACHURE_FILL_MAP[upper] ?? color;
  }
  return color;
}

function getHexLuminance(hex: string): number | null {
  const m = hex.trim().match(/^#([0-9a-fA-F]{6})$/);
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function resolveLabelColor(
  stroke: string,
  fill: string,
  fillStyle: FillStyle,
  theme: ThemeMode,
): string {
  if (theme === "dark" && fill !== "transparent" && fill !== "none" && fillStyle === "solid") {
    const resolvedFill = resolveFill(fill, fillStyle, theme);
    const lum = getHexLuminance(resolvedFill);
    if (lum !== null && lum > 0.65) {
      return "#0F172A";
    }
  }
  return resolveStroke(stroke, theme);
}
