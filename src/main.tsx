// Must stay first: reads the join link before config.ts consumes the URL hash.
import "./linkCapture";
import { StrictMode, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import "@baditaflorin/mesh-common/styles.css";
import "./styles.css";
import { blockCrossOriginFetch, serverMode } from "./serverMode";

const root = document.getElementById("root");
if (!root) throw new Error("Root element is missing");
const mount = createRoot(root);

// Server mode (`camhub serve`) loads a lean app that never joins the mesh; the mesh app (and its
// room, signaling and TURN code) is not even loaded then.
let app: Promise<ReactElement>;
if (serverMode()) {
  blockCrossOriginFetch(); // belt and braces next to the server's CSP: this page talks to its own origin only
  app = import("./ServerApp").then((m) => <m.ServerApp />);
} else {
  app = import("./App").then((m) => <m.App />);
}

void app.then((el) => mount.render(<StrictMode>{el}</StrictMode>));
