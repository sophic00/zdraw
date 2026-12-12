import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const port = Number(process.env.FUZZ_PORT || 5179);
const duration = process.env.FUZZ_DURATION || "20s";
const origin = `http://127.0.0.1:${port}`;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "zdraw-bombadil-"));
const tracePath = path.join(tempDir, "trace.bin");

async function waitForServer(url, proc, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (proc.exitCode !== null) {
      throw new Error(`Dev server exited prematurely with code ${proc.exitCode}`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for dev server at ${url}`);
}

function runCommand(cmd, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: "inherit", env });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      resolve({ code: code ?? 1, signal });
    });
  });
}

const serverEnv = {
  ...process.env,
  ZDRAW_EPHEMERAL_STATE: "1",
};

const viteBin = path.resolve("node_modules/vite/bin/vite.js");
const bombadilBin = path.resolve("node_modules/@antithesishq/bombadil/bin/bombadil.js");

const viteProc = spawn(
  process.execPath,
  [viteBin, "--port", String(port), "--host", "127.0.0.1", "--bypass-lock"],
  {
    stdio: "inherit",
    env: serverEnv,
    detached: true,
  },
);

function killServer() {
  if (viteProc.pid && viteProc.exitCode === null) {
    try {
      process.kill(-viteProc.pid, "SIGTERM");
    } catch {
      try {
        viteProc.kill("SIGTERM");
      } catch {
        // Already exited
      }
    }
  }
}

process.on("SIGINT", () => {
  killServer();
  process.exit(130);
});
process.on("SIGTERM", () => {
  killServer();
  process.exit(143);
});

let passed = false;
try {
  await waitForServer(`${origin}/api/auth/status`, viteProc);
  const res = await runCommand(
    process.execPath,
    [
      bombadilBin,
      "browser",
      "test",
      "--headless",
      "--exit-on-violation",
      "--time-limit",
      duration,
      "--output-path",
      tracePath,
      origin,
      "fuzz/bombadil.spec.ts",
    ],
    process.env,
  );

  if (res.code === 0) {
    passed = true;
  } else {
    console.error(`\nBombadil exited with code ${res.code}. Trace saved at: ${tracePath}`);
    process.exitCode = res.code;
  }
} finally {
  killServer();
  if (passed) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
