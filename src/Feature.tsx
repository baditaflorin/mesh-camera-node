import { useMemo, useState } from "react";
import {
  MeshPermissionGate,
  MeshPresence,
  MeshStatusPill,
  MeshSurface,
  useCamera,
  type MeshConfig,
  type YRoom,
} from "@baditaflorin/mesh-common";
import { simRequested } from "./nodeConfig";
import type { CamEvent, Check, CheckState, NodeStatus } from "./protocol";
import { useCamNode } from "./useCamNode";
import { useScreenAwake, wakeLockLine } from "./wakeLock";

type Props = { room: YRoom | null; config: MeshConfig };

const TONE: Record<NodeStatus, "live" | "warning" | "danger" | "neutral"> = {
  running: "live",
  loading: "warning",
  idle: "neutral",
  no_camera: "danger",
  denied: "danger",
  error: "danger",
};

function checkLabel(c: Check): string {
  return c.type === "object" ? `object: ${c.params.label ?? "?"}` : c.type.replace("_", " ");
}

function stateText(c: Check, s: CheckState | undefined): string {
  if (!s) return "waiting";
  if (c.type === "person_count") return `${s.count} ${s.count === 1 ? "person" : "people"}`;
  if (s.present === undefined) return "watching";
  return s.present ? (c.type === "motion" ? "motion" : "present") : c.type === "motion" ? "still" : "absent";
}

function eventText(e: CamEvent): string {
  if (e.state === "count") return `${e.count ?? 0} ${e.count === 1 ? "person" : "people"}`;
  return e.state;
}

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour12: false });

export function Feature({ room }: Props) {
  const sim = useMemo(() => simRequested(window.location.search, sessionStorage), []);
  const [armed, setArmed] = useState(false);
  const supported = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
  const cam = useCamera({ armed: armed && !sim && supported, facing: "environment" });
  const node = useCamNode({
    room,
    sim,
    armed,
    cameraSupported: supported,
    cameraReady: cam.ready,
    cameraError: cam.error,
    videoRef: cam.videoRef,
  });
  // A phone screen that sleeps stops the camera, so hold the screen awake while running.
  const awake = useScreenAwake(node.status === "running");

  return (
    <MeshSurface as="section" tone="raised" padding="lg" className="cam-node">
      <p className="cam-eyebrow">Camera node{sim ? " (simulated)" : ""}</p>
      <h2 className="cam-name">{node.name}</h2>
      <div className="cam-row">
        <MeshStatusPill tone={TONE[node.status]} dot announce="polite">
          {node.status.replace("_", " ")}
        </MeshStatusPill>
        <MeshPresence count={room ? room.peerCount + 1 : 1} label="in the room" state={room ? "connected" : "connecting"} />
      </div>
      {node.detail && <p role="alert">{node.detail}</p>}
      {node.status === "running" && <p className="cam-note">{wakeLockLine(awake)}</p>}

      {!sim && !armed && supported && (
        <MeshPermissionGate capability="camera" onRequest={() => setArmed(true)} requestLabel="Start camera">
          <p className="cam-note">Video stays on this device. Only detection events are shared with the room.</p>
        </MeshPermissionGate>
      )}
      {!sim && armed && supported && (node.status === "denied" || node.status === "no_camera" || node.status === "error") && (
        <button
          type="button"
          className="mesh-btn mesh-btn-primary"
          onClick={() => {
            setArmed(false);
            setTimeout(() => setArmed(true), 0);
          }}
        >
          Try again
        </button>
      )}
      {!sim && armed && supported && (
        <div className="cam-video">
          <video ref={cam.videoRef} playsInline muted aria-label="camera preview" />
          <button type="button" className="mesh-btn" onClick={() => cam.setFacing(cam.facing === "user" ? "environment" : "user")}>
            {cam.facing === "user" ? "Use back camera" : "Use front camera"}
          </button>
        </div>
      )}

      <h3 className="cam-h">Checks</h3>
      <ul className="cam-list">
        {node.checks.map((c) => (
          <li key={c.id}>
            <span>{checkLabel(c)}</span>
            <strong>{stateText(c, node.state[c.id])}</strong>
          </li>
        ))}
        {node.checks.length === 0 && <li>none assigned</li>}
      </ul>
      {node.unsupported.length > 0 && <p className="cam-note">Ignored: {node.unsupported.join(", ")}</p>}

      <h3 className="cam-h">Last events</h3>
      <ol className="cam-list" aria-live="polite">
        {node.events.slice(0, 8).map((e) => (
          <li key={e.id}>
            <span>{clock(e.t)} {e.check}</span>
            <strong>{eventText(e)}</strong>
          </li>
        ))}
        {node.events.length === 0 && <li>no events yet</li>}
      </ol>
    </MeshSurface>
  );
}
