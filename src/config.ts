import { createMeshConfig } from "@baditaflorin/mesh-common";
import { ACCENT_HEX } from "./accent";

export const config = createMeshConfig({
  appName: "mesh-camera-node",
  // Define a real ordered trail when this app gains navigable feature states.
  breadcrumbs: false,
  shellLayout: "inset",
  description: "Camera node for the camera-mesh: phones and tablets report person/motion events to the mesh",
  accentHex: ACCENT_HEX,
  version: __APP_VERSION__,
  commit: __GIT_COMMIT__,
  // Point a LAN or self-hosted install at its own signaling server and TURN issuer.
  // Unset keeps the fleet defaults; an empty VITE_TURN_TOKEN_URL turns the TURN fetch off.
  signalingUrl: import.meta.env.VITE_SIGNALING_URL,
  turnTokenUrl: import.meta.env.VITE_TURN_TOKEN_URL,
});
