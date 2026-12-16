/**
 * Studio login: one admin password (the ADMIN_PASSWORD secret) and a signed
 * session cookie. Guards /api/* and /agents/*; /hooks/* carries its own tokens.
 *
 * The cookie is `<expiry>.<HMAC(expiry)>`, keyed by the password, so changing
 * ADMIN_PASSWORD signs everyone out. With no password set, the studio only
 * opens on localhost (local dev); a deployed studio shows how to set one.
 */
import { Hono, type Context, type Next } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

type AppEnv = { Bindings: Env };

const COOKIE = "studio_session";
const MAX_AGE_S = 30 * 24 * 60 * 60;
const enc = new TextEncoder();

const isLocal = (url: string) => {
  const host = new URL(url).hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
};

const b64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

async function hmacKey(password: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(`agent-studio-session:${password}`));
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function sign(password: string, payload: string): Promise<string> {
  return b64url(await crypto.subtle.sign("HMAC", await hmacKey(password), enc.encode(payload)));
}

/** Constant-time string comparison (hash first so lengths always match). */
async function same(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

async function validSession(c: Context<AppEnv>, password: string): Promise<boolean> {
  const value = getCookie(c, COOKIE);
  if (!value) return false;
  const [exp, sig] = value.split(".");
  if (!exp || !sig || !(Number(exp) > Date.now())) return false;
  return same(sig, await sign(password, exp));
}

type AuthState = "ok" | "login" | "no-password";

async function authState(c: Context<AppEnv>): Promise<AuthState> {
  const password = c.env.ADMIN_PASSWORD;
  if (!password) return isLocal(c.req.url) ? "ok" : "no-password";
  return (await validSession(c, password)) ? "ok" : "login";
}

/** Blocks cross-site requests that ride on the cookie (form posts, cross-site WebSockets). */
function crossSite(c: Context<AppEnv>): boolean {
  const origin = c.req.header("origin");
  if (!origin) return false;
  if (c.req.method === "GET" && c.req.header("upgrade")?.toLowerCase() !== "websocket") return false;
  return origin !== new URL(c.req.url).origin;
}

export async function requireAuth(c: Context<AppEnv>, next: Next) {
  if (crossSite(c)) return c.json({ error: "Cross-site request refused" }, 403);
  const state = await authState(c);
  if (state === "ok") return next();
  return c.json({ error: "Sign in required", auth: state }, 401);
}

export const auth = new Hono<AppEnv>();

auth.get("/me", async (c) => {
  const state = await authState(c);
  return c.json({ auth: state, passwordSet: !!c.env.ADMIN_PASSWORD });
});

auth.post("/login", async (c) => {
  if (crossSite(c)) return c.json({ error: "Cross-site request refused" }, 403);
  const password = c.env.ADMIN_PASSWORD;
  if (!password) return c.json({ error: "No ADMIN_PASSWORD is set on this Worker.", auth: "no-password" }, 400);
  const body = await c.req.json<{ password?: unknown }>().catch(() => ({ password: undefined }));
  const given = typeof body.password === "string" ? body.password : "";
  if (!(await same(given, password))) {
    await new Promise((r) => setTimeout(r, 600)); // slow down guessing
    return c.json({ error: "Wrong password." }, 401);
  }
  const exp = String(Date.now() + MAX_AGE_S * 1000);
  setCookie(c, COOKIE, `${exp}.${await sign(password, exp)}`, {
    httpOnly: true,
    secure: !isLocal(c.req.url),
    sameSite: "Lax",
    path: "/",
    maxAge: MAX_AGE_S,
  });
  return c.json({ auth: "ok" });
});

auth.post("/logout", (c) => {
  deleteCookie(c, COOKIE, { path: "/" });
  return c.json({ auth: "login" });
});
