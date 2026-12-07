import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

/**
 * Serves (dev) and emits (build) MediaPipe's wasm runtime from this app's own
 * origin at <base>mediapipe/wasm/, so the page needs no third-party CDN for it.
 * About 15 MB, fetched only when a person/object check starts.
 */
function mediapipeWasm(base: string): Plugin {
  const dir = resolve("node_modules/@mediapipe/tasks-vision/wasm");
  const files = ["vision_wasm_internal.js", "vision_wasm_internal.wasm"];
  return {
    name: "mediapipe-wasm",
    configureServer(server) {
      server.middlewares.use(`${base}mediapipe/wasm`, (req, res, next) => {
        const name = files.find((f) => req.url?.split("?")[0] === `/${f}`);
        if (!name) return next();
        res.setHeader("Content-Type", name.endsWith(".wasm") ? "application/wasm" : "text/javascript");
        res.end(readFileSync(resolve(dir, name)));
      });
    },
    generateBundle() {
      for (const f of files) {
        this.emitFile({ type: "asset", fileName: `mediapipe/wasm/${f}`, source: readFileSync(resolve(dir, f)) });
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const commit = env.VITE_GIT_COMMIT || env.GITHUB_SHA || "local";
  const version = env.VITE_APP_VERSION || process.env.npm_package_version || "0.1.0";

  return {
    base: "/mesh-camera-node/",
    plugins: [react(), mediapipeWasm("/mesh-camera-node/")],
    define: {
      __APP_VERSION__: JSON.stringify(version),
      __GIT_COMMIT__: JSON.stringify(commit.slice(0, 12)),
    },
    // file:../mesh-common can resolve React/Yjs from its own node_modules,
    // creating duplicate instances. Dedupe forces the app's copy to win.
    resolve: {
      dedupe: ["react", "react-dom", "yjs", "y-webrtc"],
    },
    build: {
      outDir: "docs",
      emptyOutDir: false,
      sourcemap: true,
    },
  };
});
