import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useAwareness, type YRoom } from "@baditaflorin/mesh-common";
import { FrameAnalyzer, ObjectModel, resolveModelUrl, simObservation } from "./detectors";
import { Engine, requirements, type Detection, type Observation } from "./engine";
import { ensureNode, readPassword, saveNode, type StoredNode } from "./nodeConfig";
import { deriveKey, openCam, sealCam, type SealedCam } from "./secure";
import type { Battery } from "./unattended";
import type { ServerLinkView } from "./useServerLink";
import {
  AWARENESS_FIELD,
  CHECK_TYPES,
  DEFAULT_CHECKS,
  PROTOCOL_VERSION,
  assignedChecks,
  classifyCameraError,
  isSpatial,
  parseChecks,
  type CamEvent,
  type CamState,
  type Check,
  type CheckState,
  type HubState,
  type NodeStatus,
} from "./protocol";

const TICK_MS = 200; // about 5 frames per second
const PUBLISH_MS = 1000; // live count/confidence are published at most once a second

type Awareness = { cam?: CamState | HubState | SealedCam };

export type CamNodeView = {
  name: string;
  status: NodeStatus;
  detail?: string;
  checks: Check[];
  unsupported: string[];
  state: Record<string, CheckState>;
  /** Newest first, for display. */
  events: CamEvent[];
  hubRev: number | null;
  /** True when a room password is in use: everything published is encrypted. */
  secured: boolean;
  /** Other peers in the room that publish a `cam` field. */
  camPeers: number;
  /** Change this device's checks (drawn zones, lines, lights); saved like checks from a link. */
  updateChecks: (fn: (current: Check[]) => Check[]) => void;
  /** The latest frame's detections and brightness plus the live check state, for the preview overlay. */
  getLive: () => LiveFrame;
};

/** What the preview overlay draws: refreshed every frame, never published. */
export type LiveFrame = {
  t: number;
  objects: Detection[];
  brightness?: number;
  state: Record<string, CheckState>;
};

type Options = {
  room: YRoom | null;
  /** Server mode (`camhub serve`): state goes up this link and assignments come down it; the mesh is not used. */
  link?: ServerLinkView | null;
  sim: boolean;
  armed: boolean;
  /** False when the browser has no getUserMedia (for example a non-HTTPS page). */
  cameraSupported: boolean;
  cameraReady: boolean;
  cameraError: string | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  /** The picture froze or was lost: not watching, whatever the camera says. */
  stalled?: boolean;
  /** Reported to the server (server mode), with a heartbeat. */
  battery?: Battery | null;
};

/** How often a phone says it is alive even when nothing changes (server mode). */
const BEAT_MS = 10_000;

function newInstance(): string {
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function wasmBase(): string {
  return `${import.meta.env.BASE_URL}mediapipe/wasm`;
}

export function useCamNode(o: Options): CamNodeView {
  const aw = useAwareness<Awareness>(o.room);
  const [stored, setStored] = useState<StoredNode>(() => ensureNode(localStorage));
  const checks = useMemo(() => stored.checks ?? DEFAULT_CHECKS, [stored.checks]);
  // In server mode the server names the phone; the stored name is only the mesh-mode name.
  const nodeName = o.link?.name ?? stored.name;
  const need = useMemo(() => requirements(checks), [checks]);

  // Optional room password (from the join link): derive the key once per room, publish nothing until it exists.
  const [password] = useState<string | null>(() => (o.link ? null : readPassword(localStorage)));
  const roomId = o.room?.roomId ?? null;
  const [key, setKey] = useState<CryptoKey | null>(null);
  useEffect(() => {
    setKey(null);
    if (!password || !roomId) return;
    let cancelled = false;
    deriveKey(password, roomId)
      .then((k) => {
        if (!cancelled) setKey(k);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [password, roomId]);
  const sealSeq = useRef(0);

  const instance = useRef<string>("");
  if (!instance.current) instance.current = newInstance();
  const engine = useRef<Engine | null>(null);
  if (!engine.current) engine.current = new Engine(instance.current);

  const [model, setModel] = useState<{ phase: "none" | "loading" | "ready" | "error"; detail?: string }>({ phase: "none" });
  const modelRef = useRef<ObjectModel | null>(null);
  const [snap, setSnap] = useState<{ events: CamEvent[]; state: Record<string, CheckState>; seq: number }>({
    events: [],
    state: {},
    seq: 0,
  });

  const live = useRef<{ t: number; objects: Detection[]; brightness?: number }>({ t: 0, objects: [] });
  const getLive = useCallback((): LiveFrame => ({ ...live.current, state: engine.current!.state() }), []);

  const storedRef = useRef(stored);
  storedRef.current = stored;
  const sendAreas = o.link?.sendAreas;
  const updateChecks = useCallback(
    (fn: (current: Check[]) => Check[]) => {
      const cur = storedRef.current;
      const next: StoredNode = { ...cur, checks: parseChecks(fn(cur.checks ?? DEFAULT_CHECKS)).checks };
      storedRef.current = next;
      saveNode(localStorage, next);
      setStored(next);
      // camhub keeps what is drawn here, so that alerts can be about it and a new assignment keeps it
      sendAreas?.((next.checks ?? []).filter(isSpatial));
    },
    [sendAreas],
  );

  // ---- status -----------------------------------------------------------
  let status: NodeStatus;
  let detail: string | undefined;
  if (o.sim) status = "running";
  else if (!o.cameraSupported) {
    status = "no_camera";
    detail = window.isSecureContext ? "this browser has no camera API" : "camera needs HTTPS (or localhost)";
  } else if (!o.armed) status = "idle";
  else if (o.cameraError) ({ status, detail } = classifyCameraError(o.cameraError));
  else if (o.stalled) {
    status = "error";
    detail = document.visibilityState === "visible" ? "no picture from the camera" : "the page is in the background";
  }
  else if (!o.cameraReady) status = "loading";
  else if (need.objects && model.phase === "error") {
    status = "error";
    detail = model.detail;
  } else if (need.objects && model.phase !== "ready") status = "loading";
  else status = "running";

  // ---- engine follows the checks ---------------------------------------
  useEffect(() => {
    engine.current!.setChecks(checks, Date.now());
  }, [checks]);

  // ---- load the object model on demand ---------------------------------
  useEffect(() => {
    if (o.sim || !o.armed || !o.cameraReady || !need.objects || modelRef.current) return;
    let cancelled = false;
    setModel({ phase: "loading" });
    ObjectModel.create({ modelUrl: resolveModelUrl(window.location.search, localStorage, !!o.link), wasmBase: wasmBase(), minScore: 0.2 })
      .then((m) => {
        if (cancelled) return m.close();
        modelRef.current = m;
        setModel({ phase: "ready" });
      })
      .catch((e: unknown) => {
        if (!cancelled) setModel({ phase: "error", detail: `person detector failed: ${e instanceof Error ? e.message : String(e)}` });
      });
    return () => {
      cancelled = true;
    };
  }, [o.sim, o.armed, o.cameraReady, need.objects]);

  useEffect(
    () => () => {
      modelRef.current?.close();
      modelRef.current = null;
    },
    [],
  );

  // ---- publish to the mesh ---------------------------------------------
  const statusRef = useRef({ status, detail, checks, unsupported: stored.unsupported, name: nodeName });
  statusRef.current = { status, detail, checks, unsupported: stored.unsupported, name: nodeName };
  const lastJson = useRef("");
  const lastAt = useRef(0);

  const publish = useRef(() => {});
  const batteryRef = useRef(o.battery);
  batteryRef.current = o.battery;
  publish.current = () => {
    if (!o.room && !o.link) return;
    if (password && !key) return; // never publish in the clear while a password is set
    const e = engine.current!;
    const s = statusRef.current;
    const cam: CamState = {
      v: PROTOCOL_VERSION,
      role: "camera",
      name: s.name,
      status: s.status,
      ...(s.detail ? { detail: s.detail } : {}),
      caps: CHECK_TYPES,
      checks: s.checks,
      unsupported: s.unsupported,
      state: e.state(),
      seq: e.seq,
      events: e.events,
      // only for camhub: the beat changes every 10 s, so a silent phone is noticed
      ...(o.link ? { health: { beat: Math.floor(Date.now() / BEAT_MS), ...batteryRef.current } } : {}),
    };
    const json = JSON.stringify(cam);
    if (json === lastJson.current) return;
    lastJson.current = json;
    lastAt.current = Date.now();
    if (o.link) {
      o.link.send(cam);
    } else if (key && roomId) {
      const n = ++sealSeq.current; // sealing is async: only the newest state is sent
      sealCam(key, roomId, cam)
        .then((sealed) => {
          if (n === sealSeq.current) aw.setLocal({ [AWARENESS_FIELD]: sealed });
        })
        .catch(() => {});
    } else {
      aw.setLocal({ [AWARENESS_FIELD]: cam });
    }
    setSnap({ events: cam.events, state: cam.state, seq: cam.seq });
  };

  // Status, name or checks changed: say so right away.
  useEffect(() => {
    publish.current();
  }, [o.room, aw.setLocal, status, detail, checks, stored.unsupported, nodeName, key]);

  // ---- heartbeat (server mode) -------------------------------------------
  const serverMode = !!o.link;
  useEffect(() => {
    if (!serverMode) return;
    const id = setInterval(() => publish.current(), BEAT_MS);
    return () => clearInterval(id);
  }, [serverMode]);

  // ---- the frame loop ---------------------------------------------------
  useEffect(() => {
    if (status !== "running") return;
    const e = engine.current!;
    const simStart = Date.now();
    const frames = !o.sim && (need.motion || need.lights) ? new FrameAnalyzer() : null;
    const id = setInterval(() => {
      const t = Date.now();
      let events: CamEvent[];
      try {
        if (o.sim) {
          const obs = simObservation(t - simStart);
          live.current = { t, objects: obs.objects ?? [], brightness: obs.brightness };
          events = e.observe(obs, t);
        } else {
          const video = o.videoRef.current;
          if (!video || video.readyState < 2 || video.videoWidth === 0) return;
          const obs: Observation = {};
          if (need.objects && modelRef.current) obs.objects = modelRef.current.detect(video, performance.now());
          if (frames) {
            const f = frames.analyze(video);
            if (f) {
              if (need.motion && f.motion !== undefined) obs.motion = f.motion;
              if (need.lights) obs.brightness = f.brightness;
            }
          }
          live.current = { t, objects: obs.objects ?? [], brightness: obs.brightness };
          events = e.observe(obs, t);
        }
      } catch (err) {
        setModel({ phase: "error", detail: `detector failed: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
      if (events.length > 0 || t - lastAt.current >= PUBLISH_MS) publish.current();
    }, TICK_MS);
    return () => clearInterval(id);
  }, [status, o.sim, o.videoRef, need.objects, need.motion, need.lights]);

  // ---- hub assignment ---------------------------------------------------
  const peers = aw.peers;
  useEffect(() => {
    if (o.link) return; // server mode: the server's assignments arrive on the link, below
    if (password && !key) return; // cannot read the hub yet
    let cancelled = false;
    void (async () => {
      for (const st of peers.values()) {
        const cam = await openCam(password ? key : null, roomId ?? "", st?.cam);
        if (cancelled) return;
        const a = assignedChecks(cam, stored.name);
        if (!a || a.rev === stored.hubRev) continue;
        const next: StoredNode = { ...stored, checks: a.checks, unsupported: a.unsupported, hubRev: a.rev };
        saveNode(localStorage, next);
        setStored(next);
        return;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [peers, stored, key, password, roomId, o.link]);

  // ---- server assignment (server mode) -----------------------------------
  // The server's `ok` and `assign` frames carry the owner's checks and a revision. Like a hub
  // assignment, a revision already applied is not applied again, so drawing a zone survives a reconnect.
  const srvAssign = o.link?.assignment ?? null;
  useEffect(() => {
    if (!srvAssign) return;
    const { checks: parsed, unsupported } = parseChecks(srvAssign.checks);
    setStored((cur) => {
      if (cur.hubRev === srvAssign.rev) return cur;
      // No checks assigned (or none valid) means the default presence check, not a camera that watches for nothing.
      const next: StoredNode = { ...cur, checks: parsed.length > 0 ? parsed : null, unsupported, hubRev: srvAssign.rev };
      saveNode(localStorage, next);
      return next;
    });
  }, [srvAssign]);

  // ---- debugging handle (dev server only) -------------------------------
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__camNode = {
      room: o.room?.roomId ?? null,
      peerId: o.room?.peerId ?? null,
      local: aw.local,
      peers: Object.fromEntries(peers),
      /** Lets a dev console impersonate the hub: setLocal({ cam: { role: "hub", rev, assign } }). */
      setLocal: aw.setLocal,
      /** The latest frame's detections (with boxes), brightness and live check state. */
      getLive,
    };
  }

  let camPeers = 0;
  for (const st of peers.values()) if (st?.cam) camPeers++;
  return {
    name: nodeName,
    status,
    detail,
    checks,
    unsupported: stored.unsupported,
    state: snap.state,
    events: [...snap.events].reverse(),
    hubRev: stored.hubRev,
    secured: password !== null,
    camPeers,
    updateChecks,
    getLive,
  };
}
