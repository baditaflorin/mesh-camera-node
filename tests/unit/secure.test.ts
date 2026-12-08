// @vitest-environment node
import { describe, expect, it } from "vitest";
import { makeMeshLinkFragment } from "@baditaflorin/mesh-common";
import { captureFromHash, readPassword } from "../../src/nodeConfig";
import { parseNodeLink } from "../../src/protocol";
import { deriveKey, isSealed, open, openCam, seal, sealCam, validPassword } from "../../src/secure";

const room = "0123456789abcdef0123456789abcdef";
const password = "correct horse battery";
const plain = '{"v":1,"role":"camera","name":"phone"}';
// Same two strings as go-camera-mesh/internal/secure/secure_test.go: one sealed by Go (IV 00..0b),
// one by WebCrypto (IV c8..d3). Each side must open the other's.
const vecGo = "AAECAwQFBgcICQoLy3noB8Np0sN4m6vOsYSrduGGswGxQmhESTOv1G3UdZkojRjGTDOBKLmhRhCZ3DPHUhyR84-t";
const vecPage = "yMnKy8zNzs_Q0dLTEEg6NcNzp9vFpLieV9z6BJzVTgF5OaVslT56oacfQDQ4LczvJ5ih-G4lxZfPhD-DId6DHQPB";

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe("room password crypto", () => {
  it("opens what Go sealed and produces exactly what the page vector says", async () => {
    const key = await deriveKey(password, room);
    expect(await open(key, room, vecGo)).toBe(plain);
    expect(await open(key, room, vecPage)).toBe(plain);
    const iv = Uint8Array.from({ length: 12 }, (_, i) => 200 + i);
    expect(await seal(key, room, plain, iv)).toBe(vecPage);
  });

  it("round-trips and rejects a wrong password, another room, tampering and junk", async () => {
    const key = await deriveKey(password, room);
    const s = await seal(key, room, "hello");
    expect(await open(key, room, s)).toBe("hello");
    expect(await seal(key, room, "hello")).not.toBe(s);
    expect(await open(await deriveKey("another password", room), room, s)).toBeNull();
    expect(await open(key, "ffffffffffffffffffffffffffffffff", s)).toBeNull();
    const flipped = s.slice(0, 20) + (s[20] === "A" ? "B" : "A") + s.slice(21);
    expect(await open(key, room, flipped)).toBeNull();
    for (const junk of ["", "!!!", "AAAA", "x".repeat(300_000)]) expect(await open(key, room, junk)).toBeNull();
  });

  it("validates passwords like the hub", () => {
    expect(validPassword("short")).toBe(false);
    expect(validPassword("eightchr")).toBe(true);
    expect(validPassword("x".repeat(65))).toBe(false);
    expect(validPassword("tab\tinside!")).toBe(false);
    expect(validPassword(42)).toBe(false);
  });
});

describe("openCam", () => {
  it("passes plain cams through only when no password is set", async () => {
    const cam = { v: 1, role: "hub", rev: 1 };
    expect(await openCam(null, room, cam)).toEqual(cam);
    expect(await openCam(null, room, { v: 1, e: "AAAA" })).toBeUndefined(); // sealed, no key
  });

  it("with a key: opens sealed cams, refuses plain and forged ones", async () => {
    const key = await deriveKey(password, room);
    const cam = { v: 1, role: "hub", name: "hub", rev: 3, assign: {} };
    const sealed = await sealCam(key, room, cam);
    expect(isSealed(sealed)).toBe(true);
    expect(await openCam(key, room, sealed)).toEqual(cam);
    expect(await openCam(key, room, cam)).toBeUndefined(); // unsigned
    expect(await openCam(key, room, { v: 1, e: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" })).toBeUndefined();
    const other = await sealCam(await deriveKey("another password", room), room, cam);
    expect(await openCam(key, room, other)).toBeUndefined();
    expect(await openCam(key, room, undefined)).toBeUndefined();
  });
});

describe("password in the join link", () => {
  const frag = (extra: unknown) => makeMeshLinkFragment({ roomId: room, extra });

  it("parseNodeLink reads a valid pw and ignores a short one", () => {
    expect(parseNodeLink({ v: 1, name: "a", pw: password })).toMatchObject({ password, fromHub: true });
    expect(parseNodeLink({ v: 1, name: "a", pw: "short" }).password).toBeNull();
    expect(parseNodeLink({ name: "a" })).toMatchObject({ password: null, fromHub: false });
    expect(parseNodeLink(undefined)).toMatchObject({ password: null, fromHub: false });
  });

  it("captureFromHash stores the password, and a hub link without pw clears it", () => {
    const s = memory();
    captureFromHash(frag({ v: 1, name: "phone", pw: password }), s);
    expect(readPassword(s)).toBe(password);
    captureFromHash(frag(undefined), s); // a bare link says nothing about it
    expect(readPassword(s)).toBe(password);
    captureFromHash(frag({ v: 1, name: "phone" }), s); // made by a hub with no password
    expect(readPassword(s)).toBeNull();
  });

  it("a password alone (no name or checks change) is still stored", () => {
    const s = memory();
    captureFromHash(frag({ v: 1, pw: password }), s);
    expect(readPassword(s)).toBe(password);
  });
});
