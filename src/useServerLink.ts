import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EnrollError, ServerLink, deviceSocketUrl, enroll, type LinkStatus, type ServerAct } from "./serverLink";
import {
  clearEnrollToken,
  clearServerCreds,
  readEnrollToken,
  readServerCreds,
  saveServerCreds,
  type ServerCreds,
} from "./serverMode";

export const NOT_REGISTERED = "This phone is not set up yet. On another device, open camhub, tap Add a camera, and point this phone's camera at the code.";
export const REPLACED = "This camera is open in another tab or window. Close it there or reload here.";
export const REMOVED = "This phone was disconnected from camhub. To use it again, tap Add a camera in camhub and scan the new code.";

export type ServerPhase =
  | "unregistered" // no credentials and no link: nothing to do
  | "enrolling"
  | "enroll_failed"
  | "rejected" // the server dropped this phone for good
  | "replaced" // the same phone opened elsewhere; a reload here takes it back
  | LinkStatus;

/** What the camera node needs from the server link. */
export type ServerLinkView = {
  phase: ServerPhase;
  /** Why the phone is not connected, for the failure phases. */
  message: string | null;
  /** The name the server gave this phone: authoritative, never editable here. */
  name: string | null;
  /** The newest assignment from the server (`seq` changes with every frame, even a repeat of the same rev). */
  assignment: { seq: number; rev: number; checks: unknown } | null;
  /** Offers the phone's current state to the server. Safe to call before the socket is open. */
  send: (cam: unknown) => void;
  /** An alert rule takes photos with this camera: the screen says so. */
  photos: boolean;
  /** The newest thing the server asked for (beep, speak, photograph); `seq` changes with each. */
  act: (ServerAct & { seq: number }) | null;
  sendAreas: (checks: unknown[]) => void;
  sendPhoto: (id: string, jpegBase64: string) => void;
};

/** Owns enrollment, the stored credentials and the socket. Nothing here touches the mesh. */
export function useServerLink(): ServerLinkView {
  // A link that was just opened wins over what this phone was before: scanning a new code always does something.
  const [creds, setCreds] = useState<ServerCreds | null>(() => (readEnrollToken(sessionStorage) ? null : readServerCreds(localStorage)));
  const [phase, setPhase] = useState<ServerPhase>(() => {
    if (readEnrollToken(sessionStorage)) return "enrolling";
    return readServerCreds(localStorage) ? "connecting" : "unregistered";
  });
  const [message, setMessage] = useState<string | null>(() =>
    readServerCreds(localStorage) || readEnrollToken(sessionStorage) ? null : NOT_REGISTERED,
  );
  const [name, setName] = useState<string | null>(creds?.name ?? null);
  const [assignment, setAssignment] = useState<ServerLinkView["assignment"]>(null);
  const seq = useRef(0);
  const [photos, setPhotos] = useState(false);
  const [act, setAct] = useState<ServerLinkView["act"]>(null);

  // 1. A link was opened: trade its one-time token for this phone's credentials.
  useEffect(() => {
    if (creds) return;
    const token = readEnrollToken(sessionStorage);
    if (!token) return;
    let cancelled = false;
    setPhase("enrolling");
    enroll(token)
      .then((c) => {
        clearEnrollToken(sessionStorage);
        saveServerCreds(localStorage, c);
        if (cancelled) return;
        setName(c.name);
        setCreds(c);
        setPhase("connecting");
      })
      .catch((e: unknown) => {
        const err = e instanceof EnrollError ? e : new EnrollError("Enrollment failed.", 0);
        // A refused token is spent or wrong; only a network failure keeps it so a reload can try again.
        if (err.status !== 0) clearEnrollToken(sessionStorage);
        if (cancelled) return;
        setMessage(err.message);
        const old = readServerCreds(localStorage);
        if (old) {
          // The new link did not work: carry on as the camera this phone already was.
          setName(old.name);
          setCreds(old);
          setPhase("connecting");
          return;
        }
        setPhase("enroll_failed");
      });
    return () => {
      cancelled = true;
    };
  }, [creds]);

  // 2. The socket. Created in a memo so `send` works before the first effect runs (the camera node publishes on mount).
  const link = useMemo(() => {
    if (!creds) return null;
    return new ServerLink(creds, deviceSocketUrl(window.location), {
      onStatus: (s) => setPhase(s),
      onAssign: (a) => {
        if (a.name) {
          setName(a.name);
          if (a.name !== creds.name) saveServerCreds(localStorage, { ...creds, name: a.name });
        }
        if (a.photos !== undefined) setPhotos(a.photos);
        setAssignment({ seq: ++seq.current, rev: a.rev, checks: a.checks });
      },
      onAct: (a) => setAct({ ...a, seq: ++seq.current }),
      onLost: (why) => {
        if (why === "replaced") {
          // The credentials are fine: keep them, stop here, and say why. A reload reconnects.
          setMessage(REPLACED);
          setPhase("replaced");
          return;
        }
        clearServerCreds(localStorage);
        setCreds(null);
        setName(null);
        setAssignment(null);
        setMessage(REMOVED);
        setPhase("rejected");
      },
    });
  }, [creds]);

  useEffect(() => {
    link?.start();
    return () => link?.stop();
  }, [link]);

  const linkRef = useRef(link);
  linkRef.current = link;
  const send = useCallback((cam: unknown) => linkRef.current?.send(cam), []);

  const sendAreas = useCallback((checks: unknown[]) => linkRef.current?.sendAreas(checks), []);
  const sendPhoto = useCallback((id: string, jpeg: string) => linkRef.current?.sendPhoto(id, jpeg), []);

  return { phase, message, name, assignment, send, photos, act, sendAreas, sendPhoto };
}
