/**
 * What a camera phone does when camhub says an alert rule fired: beep, say a sentence, take one small
 * photo. Browser APIs only, no React.
 */

export const PHOTO_WIDTH = 640;

let audio: AudioContext | null = null;

/** Browsers only let a page make sounds after somebody touched it: call this from a tap. */
export function unlockSounds(): void {
  const Ctx = window.AudioContext;
  if (!Ctx) return;
  audio ??= new Ctx();
  if (audio.state === "suspended") void audio.resume().catch(() => {});
}

/** False when the browser will keep this page silent until it is tapped. */
export function soundsReady(): boolean {
  return audio?.state === "running";
}

export function beep(): boolean {
  unlockSounds();
  if (!audio || audio.state !== "running") return false;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.frequency.value = 880;
  gain.gain.value = 0.4;
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(audio.currentTime + 0.5);
  return true;
}

export function speak(text: string): boolean {
  if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") return false;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  return true;
}

/** The current picture as a small JPEG (base64, no prefix); null when there is no picture to take. */
export function capturePhoto(video: HTMLVideoElement | null, practice: boolean): string | null {
  const canvas = document.createElement("canvas");
  const live = video && video.videoWidth > 0;
  if (!live && !practice) return null;
  const w = live ? video.videoWidth : PHOTO_WIDTH;
  const h = live ? video.videoHeight : (PHOTO_WIDTH * 3) / 4;
  const scale = Math.min(1, PHOTO_WIDTH / Math.max(w, h));
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  if (live) {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  } else {
    ctx.fillStyle = "#17706a";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#fff";
    ctx.font = "32px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Practice picture", canvas.width / 2, canvas.height / 2);
  }
  const url = canvas.toDataURL("image/jpeg", 0.6);
  return url.startsWith("data:image/jpeg;base64,") ? url.slice("data:image/jpeg;base64,".length) : null;
}
