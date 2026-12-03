/**
 * ICE servers help two browsers find a network path to each other.
 *
 * STUN: "what does my address look like from the internet?" Free, tiny, and
 * enough for most home networks. Google runs public ones.
 * TURN (added in Phase 5): a relay for networks where a direct path is
 * impossible. Media stays end-to-end encrypted even when relayed.
 */
const STUN: RTCIceServer = { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] };

/**
 * Google STUN plus a relay: your own if you set one up ("Use your own relay"),
 * otherwise the shared one the signaling server handed us. Your own replaces
 * the shared one, so the shared free quota is saved for people without one.
 */
export function getIceServers(fromServer: RTCIceServer[] = [], own?: RTCIceServer | null): RTCIceServer[] {
  return own ? [STUN, own] : [STUN, ...fromServer];
}

export function hasTurn(servers: RTCIceServer[]): boolean {
  return servers.some((s) => [s.urls].flat().some((u) => /^turns?:/.test(u)));
}

/**
 * `?relay=1` in the URL forces all traffic through TURN. Handy to check that
 * the relay works before you need it.
 */
export function forceRelay(): boolean {
  return new URLSearchParams(location.search).get("relay") === "1";
}
