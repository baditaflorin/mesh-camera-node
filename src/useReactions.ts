import { useEffect, useState, type RefObject } from "react";
import { beep, capturePhoto, speak, unlockSounds } from "./reactions";
import type { ServerLinkView } from "./useServerLink";

const SHOWN_MS = 6000;

/**
 * Carries out what camhub asks when an alert fires, and says on screen what was done, so a person
 * standing there is never photographed or spoken to without the phone saying so.
 */
export function useReactions(link: ServerLinkView | undefined, videoRef: RefObject<HTMLVideoElement | null>, sim: boolean): string | null {
  const [said, setSaid] = useState<string | null>(null);
  const act = link?.act ?? null;
  const sendPhoto = link?.sendPhoto;

  // any tap (Start camera, for one) lets the page make sounds later
  useEffect(() => {
    document.addEventListener("pointerdown", unlockSounds, { passive: true });
    return () => document.removeEventListener("pointerdown", unlockSounds);
  }, []);

  useEffect(() => {
    if (!act) return;
    const did: string[] = [];
    if (act.photo) {
      const jpeg = capturePhoto(videoRef.current, sim);
      if (jpeg) {
        sendPhoto?.(act.photo, jpeg);
        did.push("Took a photo for your alert.");
      }
    }
    let silent = false;
    if (act.beep) {
      if (beep()) did.push("Beeped.");
      else silent = true;
    }
    if (act.say) {
      if (speak(act.say)) did.push(`Saying: “${act.say}”`);
      else silent = true;
    }
    if (silent) did.push("Tap this screen once so it can make sounds.");
    setSaid(did.join(" ") || null); // nothing done: an older message must not stay up
    if (did.length === 0) return;
    const timer = setTimeout(() => setSaid(null), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [act, sendPhoto, videoRef, sim]);

  return said;
}
