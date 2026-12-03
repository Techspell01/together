/**
 * ICE servers help two browsers find a network path to each other.
 *
 * STUN: "what does my address look like from the internet?" Free, tiny, and
 * enough for most home networks. Google runs public ones.
 * TURN (added in Phase 5): a relay for networks where a direct path is
 * impossible. Media stays end-to-end encrypted even when relayed.
 */
export function getIceServers(): RTCIceServer[] {
  return [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
}
