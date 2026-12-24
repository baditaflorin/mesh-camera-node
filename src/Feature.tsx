import { useEffect, useMemo, useState } from "react";
import {
  MeshPermissionGate,
  MeshPresence,
  MeshStatusPill,
  MeshSurface,
  useCamera,
  type MeshConfig,
  type YRoom,
} from "@baditaflorin/mesh-common";
import { flipLine, newLightsCheck, newLineCheck, newZoneCheck, removeCheck, renameCheck } from "./draw";
import { simRequested } from "./nodeConfig";
import { Preview, type DrawKind } from "./Preview";
import {
  isLightsState,
  isLineState,
  isSpatial,
  type CamEvent,
  type Check,
  type CheckState,
  type NodeStatus,
} from "./protocol";
import { useCamNode } from "./useCamNode";
import type { ServerLinkView, ServerPhase } from "./useServerLink";
import { useArmed, useBattery, useCameraWatchdog } from "./useUnattended";
import { useScreenAwake, wakeLockLine } from "./wakeLock";

/** `link` is set in server mode (`camhub serve`): there is no room, the server link replaces it. */
type Props = { room: YRoom | null; config?: MeshConfig; link?: ServerLinkView };

const LINK_TONE: Partial<Record<ServerPhase, "live" | "warning" | "danger" | "neutral">> = {
  connected: "live",
  connecting: "warning",
  offline: "danger",
  replaced: "warning",
};
const LINK_TEXT: Partial<Record<ServerPhase, string>> = {
  connected: "connected to the server",
  connecting: "connecting to the server",
  offline: "offline, retrying",
  replaced: "open in another tab",
};

const TONE: Record<NodeStatus, "live" | "warning" | "danger" | "neutral"> = {
  running: "live",
  loading: "warning",
  idle: "neutral",
  no_camera: "danger",
  denied: "danger",
  error: "danger",
};

const pct = (level: number) => `${Math.round(level * 100)}%`;

function checkLabel(c: Check): string {
  switch (c.type) {
    case "object":
      return `object: ${c.params.label ?? "?"}`;
    case "zone":
      return `zone: ${c.params.name ?? c.id}`;
    case "line_crossing":
      return `line: ${c.params.name ?? c.id}`;
    default:
      return c.type.replace("_", " ");
  }
}

function stateText(c: Check, s: CheckState | undefined): string {
  if (!s) return "waiting";
  if (isLineState(s)) return `in ${s.in} · out ${s.out} · ${s.inside} inside`;
  if (isLightsState(s)) return s.on === undefined ? `watching · ${pct(s.level)}` : `${s.on ? "on" : "off"} · ${pct(s.level)}`;
  if (c.type === "person_count") return `${s.count} ${s.count === 1 ? "person" : "people"}`;
  if (s.present === undefined) return "watching";
  if (c.type === "zone") return s.present ? `occupied${s.count > 0 ? ` (${s.count})` : ""}` : "empty";
  return s.present ? (c.type === "motion" ? "motion" : "present") : c.type === "motion" ? "still" : "absent";
}

function eventText(e: CamEvent): string {
  switch (e.state) {
    case "count":
      return `${e.count ?? 0} ${e.count === 1 ? "person" : "people"}`;
    case "in":
    case "out":
      return `${e.state} (${e.count ?? 0} inside)`;
    case "on":
    case "off":
      return `lights ${e.state}${e.level === undefined ? "" : ` ${pct(e.level)}`}`;
    case "dwell":
      return `staying ${Math.round((e.ms ?? 0) / 1000)} s`;
    default:
      return e.state;
  }
}

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour12: false });

/** Name field that only applies a valid name (letters, digits, space, - and _, up to 32). */
function NameField({ value, onCommit }: { value: string; onCommit: (name: string) => boolean }) {
  const [text, setText] = useState(value);
  const [bad, setBad] = useState(false);
  const commit = () => {
    if (text.trim() === value) return setBad(false);
    const ok = onCommit(text);
    setBad(!ok);
    if (ok) setText(text.trim());
  };
  return (
    <span className="cam-name-field">
      <input
        value={text}
        maxLength={32}
        aria-label="name"
        aria-invalid={bad}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
      {bad && <small role="alert">Letters, digits, space, - and _ only.</small>}
    </span>
  );
}

export function Feature({ room, link }: Props) {
  const sim = useMemo(() => simRequested(window.location.search, sessionStorage), []);
  const supported = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
  // Remembered across reloads, so a phone on a shelf comes back by itself.
  const [armed, setArmed] = useArmed(!sim && supported);
  const [reopen, setReopen] = useState(false);
  const cam = useCamera({ armed: armed && !sim && supported && !reopen, facing: "environment" });
  const watch = useCameraWatchdog({ armed: armed && !sim && supported, ready: cam.ready, error: cam.error, videoRef: cam.videoRef });
  useEffect(() => setReopen(watch.reopening), [watch.reopening]);
  const battery = useBattery();
  const node = useCamNode({
    stalled: watch.stalled,
    battery,
    room,
    link,
    sim,
    armed,
    cameraSupported: supported,
    cameraReady: cam.ready,
    cameraError: cam.error,
    videoRef: cam.videoRef,
  });
  // A phone screen that sleeps stops the camera, so hold the screen awake while the camera should be on
  // (also while it is stalled, or the phone would sleep in the middle of recovering).
  const awake = useScreenAwake((armed && supported && !sim) || node.status === "running");

  // The picture is shown by default only while a zone, line or lights check needs it (to save battery).
  const [previewPref, setPreviewPref] = useState<boolean | null>(null);
  const [draw, setDraw] = useState<DrawKind | null>(null);
  const hasSpatial = node.checks.some(isSpatial);
  const showPreview = previewPref ?? hasSpatial;
  const previewAvailable = sim || (armed && supported);
  const mirrored = !sim && cam.facing === "user";
  const hasLights = node.checks.some((c) => c.type === "lights");

  const togglePreview = () => {
    setPreviewPref(!showPreview);
    setDraw(null);
  };

  return (
    <MeshSurface as="section" tone="raised" padding="lg" className="cam-node">
      <p className="cam-eyebrow">Camera node{sim ? " (simulated)" : ""}</p>
      <h2 className="cam-name">{node.name}</h2>
      <div className="cam-row">
        <MeshStatusPill tone={TONE[node.status]} dot announce="polite">
          {node.status.replace("_", " ")}
        </MeshStatusPill>
        {link ? (
          <MeshStatusPill tone={LINK_TONE[link.phase] ?? "neutral"} dot announce="polite">
            {LINK_TEXT[link.phase] ?? link.phase}
          </MeshStatusPill>
        ) : (
          <MeshPresence count={room ? room.peerCount + 1 : 1} label="in the room" state={room ? "connected" : "connecting"} />
        )}
      </div>
      {link?.message && <p role="alert">{link.message}</p>}
      {node.detail && <p role="alert">{node.detail}</p>}
      {node.status === "running" && <p className="cam-note">{wakeLockLine(awake)}</p>}
      {node.secured && <p className="cam-note">Encrypted with the room password.</p>}

      {!sim && !armed && supported && (
        <MeshPermissionGate capability="camera" onRequest={() => setArmed(true)} requestLabel="Start camera">
          <p className="cam-note">
            Video stays on this device. Only detection events are shared with {link ? "your camhub server" : "the room"}.
          </p>
        </MeshPermissionGate>
      )}
      {!sim && armed && supported && (node.status === "denied" || node.status === "no_camera" || node.status === "error") && (
        <button
          type="button"
          className="mesh-btn mesh-btn-primary"
          onClick={() => {
            setReopen(true);
            setTimeout(() => setReopen(false), 0);
          }}
        >
          Try again
        </button>
      )}

      {!sim && armed && supported && (
        <button type="button" className="mesh-btn" onClick={() => setArmed(false)}>
          Stop camera
        </button>
      )}

      {previewAvailable && (
        <div className="cam-preview">
          <div className="cam-toolbar">
            <button type="button" className="mesh-btn" aria-pressed={showPreview} onClick={togglePreview}>
              {showPreview ? "Hide preview" : "Show preview"}
            </button>
            {!sim && (
              <button type="button" className="mesh-btn" onClick={() => cam.setFacing(cam.facing === "user" ? "environment" : "user")}>
                {cam.facing === "user" ? "Use back camera" : "Use front camera"}
              </button>
            )}
          </div>
          {showPreview && (
            <div className="cam-toolbar" role="group" aria-label="add a check on the picture">
              <button type="button" className="mesh-btn" aria-pressed={draw === "zone"} onClick={() => setDraw(draw === "zone" ? null : "zone")}>
                Add zone
              </button>
              <button type="button" className="mesh-btn" aria-pressed={draw === "line"} onClick={() => setDraw(draw === "line" ? null : "line")}>
                Add line
              </button>
              <button
                type="button"
                className="mesh-btn"
                disabled={hasLights}
                onClick={() =>
                  node.updateChecks((cur) => {
                    const c = newLightsCheck(cur);
                    return c ? [...cur, c] : cur;
                  })
                }
              >
                Add lights check
              </button>
            </div>
          )}
          {showPreview && draw && (
            <p className="cam-note" role="status">
              {draw === "zone"
                ? "Drag on the picture to draw a zone."
                : 'Drag on the picture to draw a line. The arrow marks the way that counts as "in".'}
            </p>
          )}
          <Preview
            videoRef={sim ? null : cam.videoRef}
            visible={showPreview}
            mirrored={mirrored}
            checks={node.checks}
            getLive={node.getLive}
            draw={showPreview ? draw : null}
            onZone={(r) => {
              node.updateChecks((cur) => [...cur, newZoneCheck(cur, r)]);
              setDraw(null);
            }}
            onLine={(l) => {
              node.updateChecks((cur) => [...cur, newLineCheck(cur, l)]);
              setDraw(null);
            }}
          />
        </div>
      )}

      <h3 className="cam-h">Checks</h3>
      <ul className="cam-list">
        {node.checks.map((c) => (
          <li key={c.id} className={isSpatial(c) ? "cam-check-spatial" : undefined}>
            <span>{checkLabel(c)}</span>
            <strong>{node.status === "running" ? stateText(c, node.state[c.id]) : "not watching"}</strong>
            {isSpatial(c) && (
              <span className="cam-check-tools">
                {(c.type === "zone" || c.type === "line_crossing") && (
                  <NameField
                    value={c.params.name ?? c.id}
                    onCommit={(name) => {
                      const next = renameCheck(node.checks, c.id, name);
                      if (!next) return false;
                      node.updateChecks(() => next);
                      return true;
                    }}
                  />
                )}
                {c.type === "line_crossing" && (
                  <button type="button" className="mesh-btn" onClick={() => node.updateChecks((cur) => flipLine(cur, c.id))}>
                    Flip in/out
                  </button>
                )}
                <button type="button" className="mesh-btn" aria-label={`delete ${checkLabel(c)}`} onClick={() => node.updateChecks((cur) => removeCheck(cur, c.id))}>
                  Delete
                </button>
              </span>
            )}
          </li>
        ))}
        {node.checks.length === 0 && <li>none assigned</li>}
      </ul>
      {node.unsupported.length > 0 && <p className="cam-note">Ignored: {node.unsupported.join(", ")}</p>}

      <h3 className="cam-h">Last events</h3>
      <ol className="cam-list" aria-live="polite">
        {node.events.slice(0, 8).map((e) => (
          <li key={e.id}>
            <span>
              {clock(e.t)} {e.check}
            </span>
            <strong>{eventText(e)}</strong>
          </li>
        ))}
        {node.events.length === 0 && <li>no events yet</li>}
      </ol>
    </MeshSurface>
  );
}
