// Imported first in main.tsx: it must see the URL hash before config.ts runs
// createMeshConfig, which consumes and clears it. See nodeConfig.captureFromHash.
// In server mode (`camhub serve`) the hash carries `enroll=<token>` instead: it is taken out
// of the address bar here, before anything else can read it. See serverMode.captureEnrollToken.
import { captureFromHash, noteSimFlag } from "./nodeConfig";
import { captureEnrollToken, serverMode } from "./serverMode";

try {
  noteSimFlag(window.location.hash, sessionStorage);
  if (serverMode()) captureEnrollToken(window.location, window.history, sessionStorage);
  else captureFromHash(window.location.hash, localStorage);
} catch {
  /* storage unavailable: a node opened without storage uses defaults */
}

// The same for a link opened in a tab that already shows the app: MeshShell then takes the room out
// of the hash and reloads. This listener is added first, so it runs first and keeps the rest of the
// link: the name, the checks and the room password.
if (!serverMode()) {
  window.addEventListener("hashchange", () => {
    try {
      noteSimFlag(window.location.hash, sessionStorage);
      captureFromHash(window.location.hash, localStorage);
    } catch {
      /* storage unavailable */
    }
  });
}
