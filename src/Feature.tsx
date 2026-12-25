import { useEffect, useMemo, useState } from "react";
import {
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

const LINK_TEXT: Partial<Record<ServerPhase, string>> = {
  connected: "Connected to your camhub",
  connecting: "Connecting to your camhub…",
  offline: "No connection. Trying again…",
  replaced: "This camera is open in another tab",
};

type Tone = "ok" | "wait" | "bad";

/** What the big status says: the state in two or three words, and what to do about it. */
const STATE: Record<NodeStatus, { tone: Tone; title: string; help: string }> = {
  running: { tone: "ok", title: "Watching", help: "" },
  loading: { tone: "wait", title: "Starting…", help: "This takes a few seconds." },
  idle: { tone: "wait", title: "Not watching yet", help: "Tap the button below." },
  no_camera: { tone: "bad", title: "No camera found", help: "Close other camera apps, then tap Try again." },
  denied: { tone: "bad", title: "Camera blocked", help: "Allow the camera for this page in your browser's settings, then tap Try again." },
  error: { tone: "bad", title: "Camera problem", help: "Tap Try again. If it stays, reload the page." },
};

const MARK: Record<Tone, string> = { ok: "✓", wait: "•", bad: "!" };

const pct = (level: number) => `${Math.round(level * 100)}%`;

/** What the camera makes of the picture, so the person can tell it is pointed the right way. */
function seeing(checks: readonly Check[], state: Record<string, CheckState>): string {
  const bits: string[] = [];
  for (const c of checks) {
    const s = state[c.id];
    if (!s) continue;
    if (isLineState(s)) bits.push(`${s.in} in, ${s.out} out`);
    else if (isLightsState(s)) {
      if (s.on !== undefined) bits.push(s.on ? "The lights are on" : "The lights are off");
    } else if (c.type === "person_count") bits.push(s.count === 0 ? "I can't see anyone" : `I can see ${s.count} ${s.count === 1 ? "person" : "people"}`);
    else if (s.present === undefined) continue;
    else if (c.type === "person_presence") bits.push(s.present ? "I can see someone" : "I can't see anyone");
    else if (c.type === "motion") bits.push(s.present ? "Something is moving" : "Nothing is moving");
    else if (c.type === "zone") bits.push(s.present ? `Someone is in ${c.params.name ?? c.id}` : `${c.params.name ?? c.id} is empty`);
  }
  return bits.join(" · ") || "Looking…";
}

/** The same words the camhub dashboard uses. */
function looksFor(c: Check): string {
  switch (c.type) {
    case "person_presence":
      return "a person";
    case "person_count":
      return "how many people";
    case "motion":
      return "movement";
    case "lights":
      return "lights on or off";
    case "zone":
      return `the area ${c.params.name ?? c.id}`;
    case "line_crossing":
      return `the line ${c.params.name ?? c.id}`;
    default:
      return checkLabel(c);
  }
}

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

  // A phone on a shelf does not need a bright screen. The page stays in front, so the camera keeps running.
  const [dim, setDim] = useState(false);

  const view = STATE[node.status];
  const running = node.status === "running";
  const failed = node.status === "denied" || node.status === "no_camera" || node.status === "error";
  const unplugged = !!battery && !battery.charging;

  return (
    <MeshSurface as="section" tone="raised" padding="lg" className="cam-node">
      {sim && <p className="cam-note">Practice mode: no real camera</p>}
      <h2 className="cam-name">{node.name}</h2>

      <div className={`cam-hero cam-${view.tone}`} role="status">
        <span className="cam-mark" aria-hidden="true">
          {MARK[view.tone]}
        </span>
        <strong>{view.title}</strong>
        <span>{running ? seeing(node.checks, node.state) : view.help}</span>
      </div>

      {link ? (
        <p className={`cam-link cam-link-${link.phase}`} role="status">
          {LINK_TEXT[link.phase] ?? link.phase}
        </p>
      ) : (
        <MeshPresence count={room ? room.peerCount + 1 : 1} label="in the room" state={room ? "connected" : "connecting"} />
      )}
      {link?.message && <p role="alert">{link.message}</p>}
      {node.detail && <p role="alert">{node.detail}</p>}

      {!sim && !armed && supported && (
        <>
          <button type="button" className="mesh-btn mesh-btn-primary cam-big" onClick={() => setArmed(true)}>
            Start camera
          </button>
          <p className="cam-note">
            If the phone asks to use the camera, tap Allow. Video never leaves this phone, only what it notices is sent to{" "}
            {link ? "your camhub" : "the room"}.
          </p>
        </>
      )}
      {!sim && armed && supported && failed && (
        <button
          type="button"
          className="mesh-btn mesh-btn-primary cam-big"
          onClick={() => {
            setReopen(true);
            setTimeout(() => setReopen(false), 0);
          }}
        >
          Try again
        </button>
      )}

      {armed && unplugged && (
        <p className="cam-warn" role="alert">
          Plug this phone into its charger ({battery.battery}% left).
        </p>
      )}
      {running && (
        <>
          <p className="cam-note">{wakeLockLine(awake)}</p>
          <button type="button" className="mesh-btn mesh-btn-primary cam-big" onClick={() => setDim(true)}>
            Darken the screen
          </button>
        </>
      )}
      {node.secured && <p className="cam-note">Encrypted with the room password.</p>}

      <p className="cam-note">Looks for: {node.checks.map(looksFor).join(", ") || "nothing yet"}</p>
      {node.unsupported.length > 0 && <p className="cam-note">Ignored: {node.unsupported.join(", ")}</p>}

      {previewAvailable && (
        <div className="cam-preview">
          <button type="button" className="mesh-btn" aria-pressed={showPreview} onClick={togglePreview}>
            {showPreview ? "Hide picture and setup" : "Show picture and setup"}
          </button>
          {showPreview && (
            <>
              {!sim && (
                <button type="button" className="mesh-btn" onClick={() => cam.setFacing(cam.facing === "user" ? "environment" : "user")}>
                  {cam.facing === "user" ? "Use back camera" : "Use front camera"}
                </button>
              )}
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
            </>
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

      {showPreview && node.checks.length > 0 && (
        <>
          <h3 className="cam-h">Right now</h3>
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
          </ul>
        </>
      )}

      {showPreview && node.events.length > 0 && (
        <>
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
          </ol>
        </>
      )}

      {!sim && armed && supported && (
        <button
          type="button"
          className="mesh-btn cam-stop"
          onClick={() => {
            setDim(false);
            setArmed(false);
          }}
        >
          Stop camera
        </button>
      )}

      {dim && (
        <button type="button" className={`cam-dim cam-${view.tone}`} onClick={() => setDim(false)}>
          <strong>{view.title}</strong>
          <span>Tap to light up the screen</span>
        </button>
      )}
    </MeshSurface>
  );
}
