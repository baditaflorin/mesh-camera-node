# mesh-camera-node

The browser half of camera-mesh. A phone or tablet opens a join link, taps once to
allow the camera, and publishes detection **events** (never video) into a
`mesh-common` room. Protocol: [`../PROTOCOL.md`](../PROTOCOL.md).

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
- Events are edge-triggered with hold times (`src/engine.ts`, pure, 13 unit tests): a person must
  stay `presentAfterMs` before `present` fires and be gone `absentAfterMs` before `absent`. The first
  stable answer is emitted too, as a baseline. `person_count` fires when the number has been stable for `stableMs`.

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

Verified (2026-12-07):
- `tsc --noEmit` exit 0; `vitest run` 5 files, 48 tests passed; `tsc -b && vite build` exit 0 (build server).
- In the built-in browser on the dev server with `?sim=1` and a join link: the name and the four checks from
  `x` were applied, the unsupported `thermal` check was reported, and the page showed the events. The
  published `window.__camNode.local.cam` matched PROTOCOL.md (ids `<instance>-<n>`, a ring of 16, `state`, `seq`).
- Two tabs in one browser (BroadcastChannel path): the second tab received the first tab's `cam` state.
  Impersonating a hub from a console, a node replaced its checks from `assign`, applied it once, and stored `hubRev`.
- Tapping Start camera in a pane with no camera access: status `denied`, detail `Permission denied`, no events, **Try again** shown.
- The page at 375 px width.

NOT verified:
- **Real detection.** No camera exists in the browser pane, so the MediaPipe model and wasm were never loaded
  at runtime and `MotionDetector` never ran on real frames. The build confirms they are emitted and chunked; nothing more.
- **Phones, real cameras and cellular networks.** (Update 2026-12-07: the deployed page at
  https://baditaflorin.github.io/mesh-camera-node/ in `?sim=1` mode connected to the Go hub `camhub` through the default
  `wss://turn.0docker.com/ws`, STUN only, and the hub received its events. Nothing was tried on a phone or off the local network.)
- Phones and tablets (iOS Safari arm gesture, back camera selection, battery/thermals while detecting).
- `npm run build` as written (the script needs bash, the server has none); `playwright` e2e specs from the template
  were not run and still assert the starter UI.
- Nothing was committed, pushed, or deployed. The scaffold script aborted on macOS bash 3.2 (`shopt globstar`), so
  its remaining steps (placeholder substitution, docs move) were done by hand and its `git init`/first commit were skipped.
