// Imported first in main.tsx: it must see the URL hash before config.ts runs
// createMeshConfig, which consumes and clears it. See nodeConfig.captureFromHash.
import { captureFromHash, noteSimFlag } from "./nodeConfig";

try {
  captureFromHash(window.location.hash, localStorage);
  noteSimFlag(window.location.hash, sessionStorage);
} catch {
  /* storage unavailable: a node opened without storage uses defaults */
}
