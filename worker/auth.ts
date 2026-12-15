import type { Env } from "./env";

export const SESSION_COOKIE_NAME = "zdraw_session";
const SESSION_TTL_SECONDS = 2592000;
const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX_FAILURES = 10;
const LOGIN_MAP_CAP = 1000;

const loginFailures = new Map<string, number[]>();

export function resetLoginRateLimiter(): void {
  loginFailures.clear();
}

export function checkLoginRateLimit(key: string, nowMs = Date.now()): {
  allowed: boolean;
  retryAfterSeconds: number;
} {
  const cutoff = nowMs - LOGIN_WINDOW_MS;
  const recent = (loginFailures.get(key) ?? []).filter((ts) => ts > cutoff);
  if (recent.length === 0) {
    loginFailures.delete(key);
    return { allowed: true, retryAfterSeconds: 0 };
  }
  loginFailures.set(key, recent);
  if (recent.length >= LOGIN_MAX_FAILURES) {
    const oldest = recent[0]!;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + LOGIN_WINDOW_MS - nowMs) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordLoginFailure(key: string, nowMs = Date.now()): void {
  const cutoff = nowMs - LOGIN_WINDOW_MS;
  const recent = (loginFailures.get(key) ?? []).filter((ts) => ts > cutoff);
  recent.push(nowMs);
  if (loginFailures.has(key)) {
    loginFailures.delete(key);
  } else if (loginFailures.size >= LOGIN_MAP_CAP) {
    const oldestKey = loginFailures.keys().next().value;
    if (oldestKey !== undefined) {
      loginFailures.delete(oldestKey);
    }
  }
  loginFailures.set(key, recent);
}

export function clearLoginFailures(key: string): void {
  loginFailures.delete(key);
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) {
    out += b.toString(16).padStart(2, "0");
  }
  return out;
}

async function sha256Bytes(text: string): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return new Uint8Array(digest);
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (
      a: ArrayBufferView | ArrayBuffer,
      b: ArrayBufferView | ArrayBuffer,
    ) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(a, b);
  }
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

export function isAuthConfigured(env: Pick<Env, "ZDRAW_TOKEN">): boolean {
  return typeof env.ZDRAW_TOKEN === "string" && env.ZDRAW_TOKEN.trim().length > 0;
}

export async function verifySecretToken(
  candidate: string,
  env: Pick<Env, "ZDRAW_TOKEN">,
): Promise<boolean> {
  if (!isAuthConfigured(env)) return false;
  const [a, b] = await Promise.all([
    sha256Bytes(candidate),
    sha256Bytes(env.ZDRAW_TOKEN!.trim()),
  ]);
  return constantTimeEqualBytes(a, b);
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

async function signHmacHex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret.trim()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return toHex(new Uint8Array(sig));
}

export async function createSessionToken(
  secret: string,
  sessionEpoch = 0,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const expSec = nowSec + SESSION_TTL_SECONDS;
  const nonce = randomHex(16);
  const payload = `zdraw-session-v2:${sessionEpoch}:${expSec}:${nonce}`;
  const sigHex = await signHmacHex(secret, payload);
  return `v2.${sessionEpoch}.${expSec}.${nonce}.${sigHex}`;
}

export async function verifySessionToken(
  cookieVal: string,
  secret: string,
  expectedEpoch = 0,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const parts = cookieVal.split(".");
  if (parts.length !== 5 || parts[0] !== "v2") return false;

  const [, epochStr, expStr, nonce, sigHex] = parts;
  if (!epochStr || !expStr || !nonce || !sigHex) return false;
  if (!/^\d+$/.test(epochStr) || !/^\d+$/.test(expStr)) return false;
  if (!/^[0-9a-f]+$/i.test(nonce) || !/^[0-9a-f]{64}$/i.test(sigHex)) return false;

  const epoch = Number(epochStr);
  const expSec = Number(expStr);
  if (!Number.isSafeInteger(epoch) || !Number.isSafeInteger(expSec)) return false;
  if (epoch !== expectedEpoch || expSec <= nowSec) return false;

  const payload = `zdraw-session-v2:${epoch}:${expSec}:${nonce}`;
  const expectedSigHex = await signHmacHex(secret, payload);
  const [a, b] = await Promise.all([
    sha256Bytes(sigHex.toLowerCase()),
    sha256Bytes(expectedSigHex),
  ]);
  return constantTimeEqualBytes(a, b);
}

export function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  const parts = header.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const rawVal = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
}

function formatSessionCookie(value: string, maxAge: number, requestUrl: string): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${value}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${maxAge}`,
  ];
  if (new URL(requestUrl).protocol === "https:") attrs.push("Secure");
  return attrs.join("; ");
}

export function buildSessionCookie(sessionToken: string, requestUrl: string): string {
  return formatSessionCookie(encodeURIComponent(sessionToken), SESSION_TTL_SECONDS, requestUrl);
}

export function buildClearSessionCookie(requestUrl: string): string {
  return formatSessionCookie("", 0, requestUrl);
}

export async function getOwnerAuthMethod(
  request: Request,
  env: Pick<Env, "ZDRAW_TOKEN">,
  sessionEpoch = 0,
): Promise<"bearer" | "cookie" | null> {
  if (!isAuthConfigured(env)) return null;

  const authHeader = request.headers.get("Authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token && (await verifySecretToken(token, env))) {
      return "bearer";
    }
  }

  const cookieVal = parseCookie(request.headers.get("Cookie"), SESSION_COOKIE_NAME);
  if (cookieVal && (await verifySessionToken(cookieVal, env.ZDRAW_TOKEN!, sessionEpoch))) {
    return "cookie";
  }

  return null;
}

export async function isOwnerAuthorized(
  request: Request,
  env: Pick<Env, "ZDRAW_TOKEN">,
  sessionEpoch = 0,
): Promise<boolean> {
  return (await getOwnerAuthMethod(request, env, sessionEpoch)) !== null;
}

export function unauthorizedResponse(env: Pick<Env, "ZDRAW_TOKEN">): Response {
  if (!isAuthConfigured(env)) {
    return Response.json(
      {
        error: "Server token not configured. Set ZDRAW_TOKEN secret before use.",
        code: "TOKEN_NOT_CONFIGURED",
      },
      { status: 503 },
    );
  }
  return Response.json(
    {
      error: "Unauthorized. Provide a valid Bearer token or session cookie.",
      code: "UNAUTHORIZED",
    },
    { status: 401 },
  );
}
