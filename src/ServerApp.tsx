import { MeshThemeProvider, getMeshVisualProfileTokens, meshAccentText, MeshSurface } from "@baditaflorin/mesh-common";
import { ACCENT_HEX } from "./accent";
import { Feature } from "./Feature";
import { useServerLink } from "./useServerLink";

/**
 * The page when `camhub serve` serves it. It deliberately skips the mesh shell (MeshAppProvider,
 * MeshAppFrame, useYRoom, the beacon, the online probe, the donation links): no signaling, no TURN
 * request and nothing from a third party; the only network peer is the server that served the page.
 */
export function ServerApp() {
  const link = useServerLink();
  const registered = link.phase !== "unregistered" && link.phase !== "enrolling" && link.phase !== "enroll_failed" && link.phase !== "rejected";
  return (
    <MeshThemeProvider
      defaultMode="dark"
      tokens={{
        ...getMeshVisualProfileTokens("utility"),
        accent: ACCENT_HEX,
        accentText: meshAccentText(ACCENT_HEX),
      }}
    >
      <main>
        {registered ? (
          <Feature room={null} link={link} />
        ) : (
          <MeshSurface as="section" tone="raised" padding="lg" className="cam-node">
            <p className="cam-eyebrow">Camera node</p>
            <h2 className="cam-name">{link.phase === "enrolling" ? "Registering this phone" : "Not connected"}</h2>
            <p role={link.phase === "enrolling" ? "status" : "alert"}>
              {link.phase === "enrolling" ? "One moment…" : link.message}
            </p>
          </MeshSurface>
        )}
      </main>
    </MeshThemeProvider>
  );
}
