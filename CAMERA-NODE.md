# mesh-camera-node

The browser half of camera-mesh. A phone or tablet opens a join link, taps once to
allow the camera, and publishes detection **events** (never video) into a
`mesh-common` room. Protocol: [`PROTOCOL.md`](PROTOCOL.md).

## What the Go side needs to know

| | |
|---|---|
| `storagePrefix` | **`mesh-camera-node`** (it is the `appName`; `createMeshConfig` uses it as the prefix) |
| y-webrtc room name | `mesh-camera-node:<roomId>` |
| Join link | `https://<host>/mesh-camera-node/#r=<roomId>&x=<url-encoded JSON>` |
| `x` | `{"v":1,"name":"kitchen","checks":[{"id":"c1","type":"person_presence"}]}` |
| Dev base path | `/mesh-camera-node/` (Vite `base`), so a local link is `http://localhost:5173/mesh-camera-node/#r=...` |

`p=` is **not** needed in the link. `mesh-common`'s `createMeshConfig` consumes the
hash and keeps `x` only when `p=` is present, so `src/linkCapture.ts` (imported first
in `main.tsx`) reads the hash before it is cleared and stores the name and checks in
`localStorage["mesh-camera-node:node"]`. A reload without the hash keeps them.
A new link with checks replaces the stored ones; a link with only a room leaves them.

If a node is opened with no checks anywhere it runs one default check,
`{id:"presence", type:"person_presence"}`. A node with no name gets `node-xxxx`
(random, persisted).

## Run

```bash
cd camera-mesh/mesh-common && npm install --omit=dev --ignore-scripts   # once: mesh-common's own runtime deps
cd ../mesh-camera-node && npm install
VITE_SIGNALING_URL=ws://localhost:4444 VITE_TURN_TOKEN_URL= npx vite --host 0.0.0.0 --port 5173
```

- `VITE_SIGNALING_URL` / `VITE_TURN_TOKEN_URL` override the fleet defaults
  (`wss://turn.0docker.com/ws`, `https://turn.0docker.com/credentials`). An **empty**
  `VITE_TURN_TOKEN_URL` turns the TURN fetch off (STUN only). Unset keeps the defaults.
- Open `...?sim=1#r=<room>&x=...` to run the **simulated detector** (no camera needed):
  a 12 s loop of one person, two people, nobody, which fires every event type with the
  default hold times. `sim=1` in the hash is remembered for the tab.
- The camera needs a secure context: `https://` or `localhost`. On plain `http://<LAN ip>`
  the browser exposes no camera API; the node then reports `no_camera` with the detail
  `camera needs HTTPS (or localhost)`.
- In dev (not in a production build) `window.__camNode` exposes the room id, this node's
  awareness state, the other peers' states, and `setLocal` (to impersonate a hub from a console).

## Detection

- **Person / object**: MediaPipe `ObjectDetector`, EfficientDet-Lite0 float16 (about 7 MB,
  80 COCO labels), about 5 frames per second. Engine hold times and `minConfidence` do the filtering.
  - The `@mediapipe/tasks-vision` JS is code-split (144 kB) and imported only when a person/object
    check is active and the camera is running.
  - The wasm runtime (15 MB) is served from this app's own origin at
    `<base>mediapipe/wasm/` (a Vite plugin in `vite.config.ts` serves it in dev and emits it into
    `docs/` on build). No CDN for the runtime.
  - The **model file** is not bundled. By default the browser fetches Google's published model from
    `https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite`.
    To self-host (LAN with no internet), put the file at `public/models/efficientdet_lite0.tflite`
    and open with `?model=/mesh-camera-node/models/efficientdet_lite0.tflite`, or set
    `localStorage["mesh-camera-node:modelUrl"]`. Only `http(s)://` and `/`-paths are accepted.
  - GPU delegate first, CPU fallback.
- **Motion**: the video is downscaled to 64x48 and compared to the previous frame; the score is the
  fraction of pixels whose brightness changed by more than 25/255. `threshold` is that fraction.
- Events are edge-triggered with hold times (`src/engine.ts`, pure): a person must
  stay `presentAfterMs` before `present` fires and be gone `absentAfterMs` before `absent`. The first
  stable answer is emitted too, as a baseline. `person_count` fires when the number has been stable for `stableMs`.

## Zones, entries and lights

Three more checks (spec: "Spatial and light checks" in `PROTOCOL.md`). All coordinates are fractions of the
camera frame, origin top left, measured on the **unmirrored** frame.

| check | needs | what it reports |
|---|---|---|
| `zone` | object model | `present` / `absent` for something standing inside a named rectangle, optional one-off `dwell` (with `ms`) after `dwellMs` |
| `line_crossing` | object model | `in` / `out` per crossing of a directed line, with the running number inside |
| `lights` | no model | `on` / `off` from the frame's mean brightness, with the `level` |

- **Reference point.** A detection counts as "in" a zone, or on a side of a line, by the **bottom centre of its
  box**: where the person stands, so a head or raised arm over a zone's edge does not count. Zones therefore
  work best drawn on the floor area, not around a whole body.
- **Zones** use the same hold times as presence (`presentAfterMs` 600, `absentAfterMs` 5000). `dwell` is measured
  from when the person entered and fires once per stay; it re-arms after the zone has been empty (absent) and re-entered.
  A short flicker out of the zone does not restart the stay.
- **Lines** are counted with a small tracker (`src/tracking.ts`): detections are matched frame to frame by nearest
  neighbour on their reference points (at most 0.3 of the frame apart; a track expires after 4 missed frames; ids are
  never reused). A crossing is counted when a track is more than 2.5% of the frame away from the line on the new side
  for 2 consecutive frames, at most once per track per 0.8 s, and only along the drawn segment (plus 5%), so jitter
  around the line and walking past its end do not count. The `count` is the running number inside: +1 on `in`, -1 on
  `out`, never below 0 (an `out` before any `in` leaves it at 0, and a later `in` makes it 1).
- **Limits of line counting.** It counts crossings, not people: it needs a detection every few frames (the node runs
  about 5 per second), so someone who moves more than 0.3 of the frame between two detections is seen as two people;
  two people who cross paths can swap ids; a person first seen standing on the line has no known side and is not
  counted; people carried, hidden or in a tight group are miscounted. Expect drift over hours; treat `inside` as a hint.
- **Lights** need no model: the mean brightness (luma, 0 to 1) comes from the same 64x48 frame the motion check
  uses. `on` once it has been at or above `onAbove` (0.30) for `stableMs` (3000), `off` once at or below `offBelow`
  (0.18); between the two nothing changes. **Cameras expose automatically**: in a dark room a webcam raises its gain and
  the picture can stay fairly bright, so tune `onAbove`/`offBelow` per camera and room. The preview draws the live level
  against both thresholds (bottom left) for exactly this.

## Preview and drawing

- **Show preview** is on by default only while a zone, line or lights check exists, otherwise off to save battery. When
  off, the `<video>` element stays mounted (1 px, invisible) because detection needs it and some mobile browsers stop a
  `display:none` video; nothing is painted. The picture is only drawn locally, never sent.
- **Overlay** (`src/overlay.ts`, about 15 frames per second): zones (labelled, brighter when occupied), lines with an arrow
  for the direction that counts as "in" and the in/out/inside counters, detection boxes with a dot at the reference
  point, and the lights level. The stage takes the video's own aspect ratio, so fractions map straight onto it.
- **Mirrored front camera.** The front camera preview is flipped like a mirror. The overlay and the drawing input flip with
  it, and saved coordinates are always unmirrored, so a zone drawn on the mirrored picture is in the right place for
  `camhub` and for the same device on the back camera.
- **Draw on the picture**: **Add zone** (drag a rectangle), **Add line** (drag from start to end; the arrow shows "in",
  **Flip in/out** swaps it), **Add lights check**. Each item can be renamed (letters, digits, space, `-`, `_`, up to 32)
  or deleted. Drawn items are ordinary checks: stored on the device like checks from a link and published in `state.checks`.
  A hub `assign` still wins whenever its `rev` changes, so an assignment replaces drawn items.
- **`?sim=1`** also runs a scripted scene (a person walks across the frame and back, a second one stands at the left, the
  room is lit for 6 s of every 12 s), so zone, line and lights events appear without a camera.

## Status honesty

`status` is what is true: `idle` (waiting for the tap), `loading` (camera or model starting),
`running`, `no_camera` (no API or no device), `denied`, `error` (with `detail`). Simulation is the only
mode that reports `running` without a camera, and the page says "(simulated)". After a failure the page
offers **Try again**.

## Differences from PROTOCOL.md v1 (additive; please fold into the spec)

1. `status` has an extra value **`idle`** (page open, camera not yet allowed). `loading` would have
   claimed something was starting; `no_camera` would have claimed there is none.
2. `cam` may carry an optional string **`detail`** (the reason for `denied`, `no_camera`, `error`).
3. `unsupported` is a list of the offending check **types** (for example `["thermal"]`), or the literal
   `"invalid"` for a malformed entry (bad id, duplicate id, `object` without a label).
4. `motion` events carry no `count`; `conf` on a motion event is the changed-pixel fraction.
5. A `present` event's `count` is the number of detections of that label at that moment; an `absent`
   event has `count: 0, conf: 0`.
6. Hub `assign` wins over link checks once seen: a node applies `assign[name]` whenever `rev` differs
   from the last applied one (stored as `hubRev`). A fresh link with checks resets `hubRev`, so the hub's
   assignment is applied again on top of it. An empty list is a valid assignment (node runs nothing).
7. The node name must match `[A-Za-z0-9_\- .]{1,32}`; check ids `[A-Za-z0-9_-]{1,32}`; `object` labels
   `[a-z][a-z0-9 _-]{0,31}`.

## Develop and test

Heavy Node jobs run on the build server, not on this Mac:

```bash
scripts/remote.sh npx tsc --noEmit -p tsconfig.app.json
scripts/remote.sh npx vitest run
scripts/remote.sh sh -c "npx tsc -b && npx vite build"     # the build server image has no bash, so not `npm run build`
```

`scripts/remote.sh` stages a throw-away copy with a trimmed `mesh-common` vendored in, because the
`file:../mesh-common` dependency does not exist on the server.

## What was verified, and what was not

Verified (2026-12-08, zones, entries and lights):
- Build server: `tsc --noEmit` exit 0; `vitest run` 13 files, 169 tests passed (engines for zone/line/lights, the
  tracker and line counter, drawing helpers, overlay mirroring, validation, the page's preview and edit flows);
  `tsc -b && vite build` exit 0.
- Real browser (the built-in browser pane, dev server) with the camera **faked**: `getUserMedia` returned a canvas
  stream showing a gray background of adjustable brightness and a real photograph of a standing person that was moved
  across it. The real MediaPipe model and wasm ran on those frames.
  - **Lights:** baseline `on` at level 0.6 (the gray I drew is 153/255), `off` at 0.051 when the scene went dark, `on` at
    0.6 again, each after the 1.5 s hold. Still reacts with the preview hidden.
  - **Zone:** the detector reported the person at 54 to 70% with a box; `present` followed, a `dwell` fired with
    `ms: 4003` for `dwellMs: 4000`, and after leaving (5 s) `absent`; entering again gave `present` and a second `dwell`.
  - **Line:** walking right to left across a vertical line gave `in` (count 1), then 2 on the second pass; left to right gave
    `out` (count 1); state `{in: 2, out: 1, inside: 1}`. Standing on the line for 6 s gave no crossings. Directions match the
    spec's `side()` rule.
  - **Preview:** overlay screenshots with the zone, boxes, the "IN" arrow, counters and the lights bar. On the mirrored
    (front) preview the picture, box and zone stay aligned and the arrow flips. Dragging with the mouse drew a zone and a line;
    on the mirrored preview they were saved unmirrored (a drag at screen x 440 to 560 saved `x 0.11, w 0.293`). With the
    preview hidden the stage is 1 px and invisible and detection continues.
  - **`?sim=1`** over about 27 s produced `zone present/absent`, `line_crossing in/out` and `lights on/off`.
- Two things in that run were limits of the test scene, not the app: the detector's confidence on the painted photo hovered
  around 0.5, so presence flickered at that threshold; and a person teleported farther than the tracker's 0.3 matching
  distance is a new person (a track that starts on the line has no side).

Verified earlier (2026-12-07):
- Person presence, motion and object checks, name and checks from the join link, the unsupported report, hub `assign`, the
  `denied` status with **Try again**, the page at 375 px, and the screen wake lock (unit tests only: the pane refuses the lock).
- Real detection on a faked camera: the model loads in about a second, `present` for a person and `absent` for an empty scene.
- The deployed page reaching `camhub` through the default `wss://turn.0docker.com/ws`.

NOT verified:
- **A real camera, phone or tablet.** Everything above used a faked camera in one desktop browser. Not tried: iOS Safari's
  camera permission flow, back-camera selection, touch drawing (only mouse input was used), battery and heat with an object
  model plus 15 fps overlay, real lighting changes with auto-exposure, and real people walking at real speeds.
- Line counting accuracy over time (drift), groups, and crossing at speed.
- The template's Playwright specs, which still assert the starter UI.
- `npm run build` as written (the script needs bash, the build server image has none; its two steps are run directly).
