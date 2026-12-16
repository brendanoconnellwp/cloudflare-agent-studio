/**
 * Secret values encrypted at rest in D1 with AES-GCM.
 * The key comes from the SECRETS_KEY Worker secret: 32 random bytes in base64 are
 * used as-is; any other string (a passphrase typed on the Deploy page) is hashed
 * with SHA-256 into a key. Generate a strong one with: openssl rand -base64 32
 */
import type { SecretSummary } from "./tools";

const b64 = {
  encode: (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes))),
  decode: (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)),
};

const keyCache = new Map<string, Promise<CryptoKey>>();

async function rawKeyBytes(secretsKey: string): Promise<ArrayBuffer> {
  try {
    const raw = b64.decode(secretsKey.trim());
    if (raw.byteLength === 32) return raw.buffer as ArrayBuffer;
  } catch {
    // Not base64: treat it as a passphrase.
  }
  if (secretsKey.length < 16) throw new Error("SECRETS_KEY is too short: use at least 16 characters.");
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(secretsKey));
}

function importKey(secretsKey: string | undefined): Promise<CryptoKey> {
  if (!secretsKey) throw new Error("SECRETS_KEY is not set on this Worker.");
  let key = keyCache.get(secretsKey);
  if (!key) {
    key = rawKeyBytes(secretsKey).then((raw) =>
      crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]),
    );
    keyCache.set(secretsKey, key);
  }
  return key;
}

export async function putSecret(
  db: D1Database,
  secretsKey: string | undefined,
  tenantId: string,
  name: string,
  value: string,
): Promise<void> {
  const key = await importKey(secretsKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  // Bind ciphertext to tenant+name so rows can't be swapped between secrets.
  const aad = new TextEncoder().encode(`${tenantId}:${name}`);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, new TextEncoder().encode(value));
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO secrets (id, tenant_id, name, ciphertext, iv, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id, name) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, updated_at = excluded.updated_at`,
    )
    .bind(crypto.randomUUID(), tenantId, name, b64.encode(ct), b64.encode(iv), now, now)
    .run();
}

export async function listSecrets(db: D1Database, tenantId: string): Promise<SecretSummary[]> {
  const { results } = await db
    .prepare(`SELECT name, created_at, updated_at FROM secrets WHERE tenant_id = ? ORDER BY name`)
    .bind(tenantId)
    .all<{ name: string; created_at: number; updated_at: number }>();
  return results.map((r) => ({ name: r.name, createdAt: r.created_at, updatedAt: r.updated_at }));
}

export async function deleteSecret(db: D1Database, tenantId: string, name: string): Promise<boolean> {
  const res = await db.prepare(`DELETE FROM secrets WHERE tenant_id = ? AND name = ?`).bind(tenantId, name).run();
  return res.meta.changes > 0;
}

/** Decrypts the named secrets. Missing names are absent from the result. */
export async function readSecrets(
  db: D1Database,
  secretsKey: string | undefined,
  tenantId: string,
  names: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = [...new Set(names)];
  if (unique.length === 0) return out;
  const key = await importKey(secretsKey);
  const { results } = await db
    .prepare(
      `SELECT name, ciphertext, iv FROM secrets WHERE tenant_id = ? AND name IN (${unique.map(() => "?").join(",")})`,
    )
    .bind(tenantId, ...unique)
    .all<{ name: string; ciphertext: string; iv: string }>();
  for (const r of results) {
    const aad = new TextEncoder().encode(`${tenantId}:${r.name}`);
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: b64.decode(r.iv), additionalData: aad },
      key,
      b64.decode(r.ciphertext),
    );
    out.set(r.name, new TextDecoder().decode(pt));
  }
  return out;
}
