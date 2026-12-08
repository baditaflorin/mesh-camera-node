// Optional room password: the `cam` awareness field is sealed with AES-256-GCM under a key
// derived from the password, so someone who only has the room id can neither read nor forge it.
// Same wire format as the Go hub (go-camera-mesh PROTOCOL.md, "Room password"); the test vectors
// in tests/unit/secure.test.ts and in the Go package pin both directions.

const SALT_PREFIX = "camera-mesh/v1/";
const ITERATIONS = 100_000;
const IV_LEN = 12;
const MAX_SEALED = 256 << 10;
export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 64;

/** What `cam` looks like on the wire when a password is in use. */
export type SealedCam = { v: 1; e: string };

const enc = new TextEncoder();
const dec = new TextDecoder();

/** 8 to 64 characters, no control characters (the same rule as the hub). */
export function validPassword(p: unknown): p is string {
  if (typeof p !== "string") return false;
  const n = [...p].length;
  // eslint-disable-next-line no-control-regex
  return n >= MIN_PASSWORD && n <= MAX_PASSWORD && !/[\u0000-\u001f\u007f-\u009f]/.test(p);
}

function toB64u(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64u(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The key for one room: PBKDF2-HMAC-SHA256(password, "camera-mesh/v1/" + roomId, 100000) as an AES-GCM key. */
export async function deriveKey(password: string, roomId: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: enc.encode(SALT_PREFIX + roomId), iterations: ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** base64url(iv || ciphertext || tag); the room id is the associated data. `iv` is only for tests. */
export async function seal(key: CryptoKey, roomId: string, plain: string, iv?: Uint8Array<ArrayBuffer>): Promise<string> {
  const nonce = iv ?? crypto.getRandomValues(new Uint8Array(IV_LEN));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: enc.encode(roomId) }, key, enc.encode(plain)));
  const out = new Uint8Array(nonce.length + ct.length);
  out.set(nonce);
  out.set(ct, nonce.length);
  return toB64u(out);
}

/** The plaintext, or null for a wrong key, altered data, another room or malformed input. */
export async function open(key: CryptoKey, roomId: string, sealed: string): Promise<string | null> {
  if (sealed.length > MAX_SEALED) return null;
  const raw = fromB64u(sealed);
  if (!raw || raw.length < IV_LEN + 16) return null;
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, IV_LEN), additionalData: enc.encode(roomId) }, key, raw.slice(IV_LEN));
    return dec.decode(pt);
  } catch {
    return null;
  }
}

export const isSealed = (x: unknown): x is SealedCam =>
  typeof x === "object" && x !== null && typeof (x as { e?: unknown }).e === "string";

/** Wraps a cam state for publishing. */
export async function sealCam(key: CryptoKey, roomId: string, cam: unknown): Promise<SealedCam> {
  return { v: 1, e: await seal(key, roomId, JSON.stringify(cam)) };
}

/**
 * A peer's `cam` made readable, or undefined when it must be ignored. Without a key a sealed `cam`
 * cannot be read; with one, a plain `cam` is refused (it is unsigned) and so is anything that
 * does not decrypt.
 */
export async function openCam(key: CryptoKey | null, roomId: string, cam: unknown): Promise<unknown> {
  if (!key) return isSealed(cam) ? undefined : cam;
  if (!isSealed(cam)) return undefined;
  const plain = await open(key, roomId, cam.e);
  if (plain === null) return undefined;
  try {
    return JSON.parse(plain);
  } catch {
    return undefined;
  }
}
