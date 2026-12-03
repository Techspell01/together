/**
 * Messages the two browsers send each other directly over the WebRTC
 * DataChannel (never through the server). Later phases add play/pause/seek
 * sync messages here.
 */
export type PeerMessage =
  | { t: "ping"; at: number } // `at` = sender's performance.now()
  | { t: "pong"; at: number } // echoes the ping's `at`, so the sender can compute round-trip time
  | { t: "nudge" }; // "send a heart"

/** Never trust the wire: drop anything that isn't a message we understand. */
export function parsePeerMessage(raw: unknown): PeerMessage | null {
  if (typeof raw !== "string") return null;
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== "object" || msg === null) return null;
  const m = msg as Record<string, unknown>;
  switch (m.t) {
    case "ping":
    case "pong":
      return typeof m.at === "number" ? { t: m.t, at: m.at } : null;
    case "nudge":
      return { t: "nudge" };
    default:
      return null;
  }
}
