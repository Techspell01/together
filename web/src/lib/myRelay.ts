/**
 * "Use your own relay": anyone can paste their own (free) TURN account, so the
 * app never depends on one shared free quota. It's saved only in this
 * browser (localStorage) and replaces the shared relay for this person.
 */

export interface MyRelay {
  /** "free.expressturn.com:3478", or full "turn:..." URLs separated by commas. */
  server: string;
  username: string;
  credential: string;
}

const KEY = "together:my-relay";

export function loadMyRelay(): MyRelay | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const v = value as Record<string, unknown>;
    return typeof v.server === "string" && typeof v.username === "string" && typeof v.credential === "string"
      ? { server: v.server, username: v.username, credential: v.credential }
      : null;
  } catch {
    return null;
  }
}

export function saveMyRelay(relay: MyRelay | null): void {
  try {
    if (relay) localStorage.setItem(KEY, JSON.stringify(relay));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked (private mode): the setting just won't stick */
  }
}

/**
 * "host:port" becomes a UDP and a TCP relay URL (TCP gets through some
 * firewalls that block UDP). Full turn:/turns: URLs are kept as they are.
 */
export function relayUrls(server: string): string[] {
  return server
    .split(/[\s,]+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .flatMap((p) => (/^turns?:/i.test(p) ? [p] : [`turn:${p}?transport=udp`, `turn:${p}?transport=tcp`]));
}

/** A human-readable problem with the form, or null if it looks fine. */
export function validateMyRelay(r: MyRelay): string | null {
  const parts = r.server.split(/[\s,]+/).filter(Boolean);
  if (!parts.length) return "Enter the relay server, e.g. free.expressturn.com:3478";
  const bad = parts.find((p) => !/^turns?:\S+$/i.test(p) && !/^[a-z0-9.-]+(:\d{1,5})?$/i.test(p));
  if (bad) return `"${bad}" doesn't look like a server address (expected something like host.com:3478).`;
  if (!r.username.trim()) return "Enter the username.";
  if (!r.credential.trim()) return "Enter the password.";
  return null;
}

export function toIceServer(r: MyRelay): RTCIceServer {
  return { urls: relayUrls(r.server), username: r.username.trim(), credential: r.credential.trim() };
}

export type RelayProblem = "auth" | "quota" | "unreachable";

/**
 * What a TURN server's error codes mean for a person:
 * 401/403 = wrong username/password; 486/508 = allocation quota or capacity
 * reached (e.g. the free data ran out). Anything else: couldn't reach it.
 */
export function classifyRelayErrors(codes: number[]): RelayProblem {
  if (codes.some((c) => c === 486 || c === 508)) return "quota";
  if (codes.some((c) => c === 401 || c === 403 || c === 431)) return "auth";
  return "unreachable";
}

export const RELAY_PROBLEM_TEXT: Record<RelayProblem, string> = {
  auth: "The relay rejected the username or password.",
  quota: "The relay is out of free data (or full) right now.",
  unreachable: "Couldn't reach the relay server. Check the address, or your network may block it.",
};

/**
 * Ask the relay for an address, the same thing a real call does. If it hands
 * one out, the login works. Takes a few seconds.
 */
export async function testRelay(relay: MyRelay, timeoutMs = 6000): Promise<{ ok: boolean; message: string }> {
  const pc = new RTCPeerConnection({ iceServers: [toIceServer(relay)], iceTransportPolicy: "relay" });
  const codes: number[] = [];
  let gotRelay = false;
  pc.onicecandidateerror = (e) => codes.push((e as RTCPeerConnectionIceErrorEvent).errorCode);
  pc.createDataChannel("test");
  try {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      pc.onicecandidate = (e) => {
        if (e.candidate?.candidate.includes(" typ relay")) {
          gotRelay = true;
          clearTimeout(timer);
          resolve();
        } else if (!e.candidate) {
          clearTimeout(timer);
          resolve(); // gathering finished
        }
      };
      void pc.createOffer().then((offer) => pc.setLocalDescription(offer));
    });
  } finally {
    pc.close();
  }
  if (gotRelay) return { ok: true, message: "It works ✓ The relay accepted your login." };
  return { ok: false, message: RELAY_PROBLEM_TEXT[classifyRelayErrors(codes)] };
}
