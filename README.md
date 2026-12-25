# mesh-camera-node

[![pages](https://img.shields.io/badge/live-baditaflorin.github.io%2Fmesh-camera-node-3aa8a1)](https://baditaflorin.github.io/mesh-camera-node/)
[![version](https://img.shields.io/badge/version-0.1.0-blue)](https://github.com/baditaflorin/mesh-camera-node/blob/main/package.json)
[![license](https://img.shields.io/badge/license-MIT-green)](./LICENSE)

> Camera node for the camera-mesh: phones and tablets report person/motion events to the mesh

**Live → https://baditaflorin.github.io/mesh-camera-node/**

**Source → https://github.com/baditaflorin/mesh-camera-node**

**Tip the dev (buy a coffee) → https://www.paypal.com/paypalme/florinbadita**

---

## What it is

A camera for your home automation that lives in a browser tab. Open a join link on a phone, tablet or laptop, tap once to allow the camera, and the page watches for **a person, how many people, motion, or a named object** (any of the 80 COCO labels, e.g. `cat`). It reports only small **events** ("person present", "motion absent") into a peer-to-peer room. **Video never leaves the device.** (With `camhub serve`, an alert the owner set to "add a photo" sends one still picture to their own server, and the screen says so.) A headless peer in the same room (the Go `camhub`) mints the join links, receives the events and can re-point the device later.

A **rootless-computing** app: no backend of its own beyond the WebRTC stack listed below.

- Detection runs in the browser (MediaPipe object detector, about 5 frames per second; frame differencing for motion).
- Beyond presence it can watch a **zone** you draw on the picture, count **entries and exits** across a line, and tell whether the **lights** are on, reporting an event for each (see [CAMERA-NODE.md](CAMERA-NODE.md)).
- The camera needs `https://` or `localhost`, which GitHub Pages provides.
- The hub that mints join links and receives the events: [go-camera-mesh](https://github.com/baditaflorin/go-camera-mesh) (`camhub`). Overview of the two together: [OVERVIEW.md](https://github.com/baditaflorin/go-camera-mesh/blob/main/OVERVIEW.md).
- Wire format and the join link: [PROTOCOL.md](PROTOCOL.md) (a copy; the canonical one is in go-camera-mesh). Run, model loading, status values and what was verified: [CAMERA-NODE.md](CAMERA-NODE.md).
- Append `?sim=1` to a join link to try it with a simulated detector and no camera.

## Quickstart

Join links come from the hub: `camhub invite -name kitchen -check person_presence` prints a link and a QR code. Opening it joins the room and applies the name and checks it carries. Link shape: `https://baditaflorin.github.io/mesh-camera-node/#r=<room>&x=<json>`.

For local hacking:

```bash
git clone https://github.com/baditaflorin/mesh-common
git clone https://github.com/baditaflorin/mesh-camera-node
cd mesh-common && npm install --omit=dev --ignore-scripts && cd ..
cd mesh-camera-node
npm install
npm run dev
```

`mesh-common` must sit as a **sibling** directory because `package.json` references it via `file:../mesh-common`.

## Server mode (`camhub serve`)

The same built page also runs from a `camhub serve` install (see `go-camera-mesh/SERVER.md`). The server injects
`<meta name="camhub-server" content="1">` into `index.html`; with that marker the page does not join the mesh at all.
It loads a lean app (`src/ServerApp.tsx`) with no room, no signaling, no TURN request and no third-party request:

- **Enrolling.** The owner makes a phone invite; its link is `https://<domain>/mesh-camera-node/#enroll=<token>`. The page
  takes the token out of the address bar, POSTs it once to `/api/enroll` and stores the returned `{id, secret, name}` in
  localStorage (`mesh-camera-node:srv`). A reload then goes straight to the socket. Opened without a link or stored
  registration, the page says it is not registered.
- **Socket.** `wss://<host>/ws/device`: a `hello` frame with id and secret, then `state` frames (the same state the mesh
  mode publishes, at most about 5 a second, only on change). The server sends the owner's checks (`ok`, `assign`) and
  can `revoked` the phone. It reconnects with a 1 s to 30 s backoff. A rejected or revoked phone forgets its credentials;
  a phone opened in a second tab stops there (code 4409) and keeps its credentials, a reload takes it back.
- **Name.** The server names the phone; it is never taken from the page.
- **Nothing from outside.** The detection model is served from the page's own origin (`public/models/`, SHA-256 in its
  README), the MediaPipe wasm already was, and in server mode `fetch` refuses any other origin (MediaPipe's own usage
  logger would otherwise post to a Google address).

## Left on a shelf

- A camera that was on starts again after a reload, unless the browser refuses camera access. **Stop camera** turns that off.
- A frozen or lost picture is noticed after 8 s and the camera is reopened, waiting longer between tries.
- In server mode the phone sends a heartbeat and its battery (where the browser reports it) every 10 s.
- The page can be added to the home screen. If the installed app does not know the phone, paste the phone link into it.
- Browsers stop the camera in the background: keep the page in front and the phone on a charger.

## Self-hosted infrastructure

| Repo | Endpoint | Purpose |
|---|---|---|
| https://github.com/baditaflorin/signaling-server | `wss://turn.0docker.com/ws` | y-webrtc signaling fan-out |
| https://github.com/baditaflorin/turn-token-server | `https://turn.0docker.com/credentials` | HMAC TURN creds, 1-hour TTL |
| https://github.com/baditaflorin/coturn-hetzner | `turn:turn.0docker.com:3479` | TURN relay |

## Settings overrides

The settings drawer lets the user override signaling and TURN endpoints. localStorage keys:

- `mesh-camera-node:signalingUrl`
- `mesh-camera-node:turnTokenUrl`
- `mesh-camera-node:iceServers`
- `mesh-camera-node:room`

If endpoints are blank or unreachable, the app falls back to STUN-only.

## Version + commit on every screen

The bottom-right footer on every screen of the live app shows:

- `source` → this repo
- `tip ♥` → PayPal
- `vX.Y.Z · <short-sha>` — version from `package.json` plus the build-time git commit

## Build & deploy

GitHub Pages serves the committed `docs/` directory on the `main` branch. There is no GitHub Actions build workflow; local Husky-style hooks gate formatting / typecheck / smoke build before each push.

```bash
npm run smoke                                    # build + sanity-check docs/
```

## Privacy

<!-- mesh:privacy-section:start -->
Everything you publish to a room is visible to every peer in that room. Your local device's name, key, and choices stay local. Cryptographic signatures prove **who** wrote each entry; they do **not** prevent peers from reading or copying entries. The room URL is the access control — share it deliberately.

See `docs/privacy.md` for the full threat model — capabilities used, what other peers in the mesh see, what the self-hosted infra sees, what stays local.
<!-- mesh:privacy-section:end -->

## License

MIT — see `LICENSE`.
