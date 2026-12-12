import type { Env } from "./env";

const SESSION_COOKIE_NAME = "zdraw_session";
const SESSION_PAYLOAD = "zdraw-session-v1";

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

export async function createSessionToken(secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret.trim()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(SESSION_PAYLOAD));
  return toHex(new Uint8Array(sig));
}

export function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  const parts = header.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function buildSessionCookie(sessionToken: string, requestUrl: string): string {
  const isHttps = new URL(requestUrl).protocol === "https:";
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    "Max-Age=2592000",
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

export function buildClearSessionCookie(requestUrl: string): string {
  const isHttps = new URL(requestUrl).protocol === "https:";
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    "Max-Age=0",
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

export async function isOwnerAuthorized(
  request: Request,
  env: Pick<Env, "ZDRAW_TOKEN">,
): Promise<boolean> {
  if (!isAuthConfigured(env)) return false;

  const authHeader = request.headers.get("Authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token && (await verifySecretToken(token, env))) {
      return true;
    }
  }

  const cookieVal = parseCookie(request.headers.get("Cookie"), SESSION_COOKIE_NAME);
  if (cookieVal) {
    const expected = await createSessionToken(env.ZDRAW_TOKEN!);
    const [a, b] = await Promise.all([sha256Bytes(cookieVal), sha256Bytes(expected)]);
    if (constantTimeEqualBytes(a, b)) {
      return true;
    }
  }

  return false;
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
