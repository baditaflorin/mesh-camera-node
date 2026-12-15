/**
 * Server mode: the page is served by `camhub serve`, which injects
 * `<meta name="camhub-server" content="1">` into index.html. The phone then talks to that
 * server over a WebSocket (see serverLink.ts) and never joins the peer-to-peer mesh.
 * Pure helpers, no React.
 */

type Store = Pick<Storage, "getItem" | "setItem">;

/** localStorage key for this phone's registration: `{id, secret, name}`. */
export const SRV_KEY = "mesh-camera-node:srv";
/** sessionStorage key for an enrollment token waiting to be exchanged (it is spent on first use). */
export const ENROLL_KEY = "mesh-camera-node:enroll";

/** True when the document says it came from `camhub serve`. */
export function serverMode(doc: Pick<Document, "querySelector"> | undefined = typeof document === "undefined" ? undefined : document): boolean {
  try {
    return doc?.querySelector('meta[name="camhub-server"]')?.getAttribute("content") === "1";
  } catch {
    return false;
  }
}

/** What the server gave this phone when it enrolled. The secret never leaves this device except to the server. */
export type ServerCreds = { id: string; secret: string; name: string };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{16,128}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,31}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

/** Returns the credentials when `v` has the right shape, else null. */
export function parseCreds(v: unknown): ServerCreds | null {
  if (typeof v !== "object" || v === null) return null;
  const { id, secret, name } = v as Record<string, unknown>;
  if (typeof id !== "string" || !ID_RE.test(id)) return null;
  if (typeof secret !== "string" || !SECRET_RE.test(secret)) return null;
  if (typeof name !== "string" || !NAME_RE.test(name)) return null;
  return { id, secret, name };
}

export function readServerCreds(storage: Pick<Storage, "getItem">): ServerCreds | null {
  try {
    const raw = storage.getItem(SRV_KEY);
    return raw ? parseCreds(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function saveServerCreds(storage: Store, creds: ServerCreds): void {
  try {
    storage.setItem(SRV_KEY, JSON.stringify(creds));
  } catch {
    /* storage blocked: the phone works until it is reloaded, then needs a new link */
  }
}

export function clearServerCreds(storage: Pick<Storage, "removeItem">): void {
  try {
    storage.removeItem(SRV_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Splits the `enroll` parameter out of a URL hash (`#enroll=<token>&sim=1`). `rest` is the hash
 * without it, no leading "#". An `enroll` that does not look like a token is dropped too.
 */
export function splitEnrollHash(hash: string): { token: string | null; rest: string } {
  const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  if (!params.has("enroll")) return { token: null, rest: params.toString() };
  const raw = params.get("enroll") ?? "";
  params.delete("enroll");
  return { token: TOKEN_RE.test(raw) ? raw : null, rest: params.toString() };
}

/**
 * Takes the enrollment token out of the address bar (history.replaceState, so it is not kept in the
 * history entry or shown) and parks it in sessionStorage until the page has exchanged it. Must run
 * before anything else reads the hash.
 */
export function captureEnrollToken(
  loc: Pick<Location, "hash" | "pathname" | "search">,
  history: Pick<History, "replaceState">,
  session: Store,
): void {
  if (!/(^|[#&])enroll=/.test(loc.hash)) return;
  const { token, rest } = splitEnrollHash(loc.hash);
  try {
    history.replaceState(null, "", loc.pathname + loc.search + (rest ? `#${rest}` : ""));
  } catch {
    /* ignore: the token is still captured below */
  }
  if (!token) return;
  try {
    session.setItem(ENROLL_KEY, token);
  } catch {
    /* no sessionStorage: the token is lost if the page reloads before it is exchanged */
  }
}

export function readEnrollToken(session: Pick<Storage, "getItem">): string | null {
  try {
    const t = session.getItem(ENROLL_KEY);
    return t && TOKEN_RE.test(t) ? t : null;
  } catch {
    return null;
  }
}

export function clearEnrollToken(session: Pick<Storage, "removeItem">): void {
  try {
    session.removeItem(ENROLL_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Makes `fetch` refuse any address that is not this page's own origin, so no part of the page
 * (including a library) can reach a third party, whatever the server's CSP says. MediaPipe's
 * usage logger, which posts to a Google address once a minute, is the case this exists for.
 * Returns a function that removes the guard.
 */
export function blockCrossOriginFetch(win: Pick<Window, "fetch" | "location"> = window): () => void {
  const original = win.fetch;
  if (typeof original !== "function") return () => {};
  const guarded: typeof fetch = (input, init) => {
    let url: URL;
    try {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      url = new URL(raw, win.location.href);
    } catch {
      return Promise.reject(new TypeError("blocked: unreadable address"));
    }
    if (url.protocol !== "data:" && url.protocol !== "blob:" && url.origin !== win.location.origin) {
      return Promise.reject(new TypeError(`blocked: this page only talks to ${win.location.origin}`));
    }
    return original.call(win, input, init);
  };
  win.fetch = guarded;
  return () => {
    if (win.fetch === guarded) win.fetch = original;
  };
}
