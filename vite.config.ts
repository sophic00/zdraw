import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
const persistState = env?.ZDRAW_EPHEMERAL_STATE === "1" ? false : undefined;

export default defineConfig({
  plugins: [cloudflare(persistState !== undefined ? { persistState } : undefined)],
});
