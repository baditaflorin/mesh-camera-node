import { MeshThemeProvider, getMeshVisualProfileTokens, meshAccentText, MeshSurface } from "@baditaflorin/mesh-common";
import { ACCENT_HEX } from "./accent";
import { Feature } from "./Feature";
import { ENROLL_KEY } from "./serverMode";
import { tokenFromLink } from "./unattended";
import { useServerLink } from "./useServerLink";
import { useState } from "react";

/** An installed (home-screen) app may not share the browser's storage, so a link can be pasted into it. */
function PasteLink() {
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  return (
    <form
      className="cam-paste"
      onSubmit={(e) => {
        e.preventDefault();
        const token = tokenFromLink(text);
        if (!token) return setBad(true);
        sessionStorage.setItem(ENROLL_KEY, token);
        window.location.reload();
      }}
    >
      <label htmlFor="phone-link">Paste your phone link</label>
      <input id="phone-link" value={text} autoComplete="off" autoCapitalize="off" spellCheck={false} onChange={(e) => (setText(e.target.value), setBad(false))} />
      <button type="submit" className="mesh-btn mesh-btn-primary">
        Connect
      </button>
      {bad && <p role="alert">That is not a phone link. Copy the whole link from the camhub dashboard.</p>}
    </form>
  );
}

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
            {link.phase !== "enrolling" && <PasteLink />}
          </MeshSurface>
        )}
      </main>
    </MeshThemeProvider>
  );
}
