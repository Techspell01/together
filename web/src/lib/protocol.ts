/**
 * Messages the two browsers send each other directly over the WebRTC
 * DataChannel (never through the server).
 */

/** Everything needed to reproduce what a player is doing. */
export interface PlaybackState {
  paused: boolean;
  /** Seconds into the movie at the moment the message was sent. */
  position: number;
  /** The chosen speed (1 = normal), not including drift-correction nudges. */
  rate: number;
}

/**
 * Orders playback actions so both browsers agree on which one is newest.
 * Compared by `seq` first; on a tie (both pressed something at the same
 * moment) the higher peer id wins. Both sides compare the same way, so
 * they always reach the same answer.
 */
export interface Version {
  seq: number;
  by: string;
}

export type SyncReason = "play" | "pause" | "seek" | "rate" | "reply";
export type CommandAction = "play" | "pause" | "seek" | "rate";

export interface FileInfo {
  name: string;
  size: number;
  duration: number;
}

export type PeerMessage =
  | { t: "ping"; at: number } // `at` = sender's performance.now()
  | { t: "pong"; at: number } // echoes the ping's `at`, so the sender can compute round-trip time
  | { t: "nudge" } // "send a heart"
  // Someone pressed a control. `requested` = done on the partner's behalf (see "cmd").
  | { t: "state"; v: Version; s: PlaybackState; reason: SyncReason; requested?: boolean }
  | { t: "hb"; v: Version; s: PlaybackState } // heartbeat from the reference player
  | { t: "file"; file: FileInfo } // what I loaded (metadata only; the file never leaves the device)
  | { t: "want-state" } // "I just loaded my file: where are we?"
  // Stream mode: I'm (no longer) sending my movie live. `id` = the MediaStream
  // id the partner will see on the incoming tracks, to tell it from webcams.
  | { t: "stream"; on: boolean; id: string }
  // Stream mode: the viewer asks the person with the file to do something.
  | { t: "cmd"; action: CommandAction; value?: number }
  // Webcam/mic state, so the partner can show "camera off" instead of a black
  // tile. `id` = the MediaStream id of our webcam tracks.
  | { t: "av"; id: string; cam: boolean; mic: boolean }
  // Screen share started/stopped. `id` = the MediaStream id of the share's tracks.
  | { t: "screen"; on: boolean; id: string };

export function compareVersions(a: Version, b: Version): number {
  if (a.seq !== b.seq) return a.seq - b.seq;
  return a.by < b.by ? -1 : a.by > b.by ? 1 : 0;
}

/** Never trust the wire: drop anything that isn't a well-formed message. */
export function parsePeerMessage(raw: unknown): PeerMessage | null {
  if (typeof raw !== "string") return null;
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(msg)) return null;
  switch (msg.t) {
    case "ping":
    case "pong":
      return isNum(msg.at) ? { t: msg.t, at: msg.at } : null;
    case "nudge":
      return { t: "nudge" };
    case "want-state":
      return { t: "want-state" };
    case "state":
      return isVersion(msg.v) && isState(msg.s) && isReason(msg.reason)
        ? { t: "state", v: msg.v, s: msg.s, reason: msg.reason, requested: msg.requested === true }
        : null;
    case "stream":
      return typeof msg.on === "boolean" && typeof msg.id === "string" ? { t: "stream", on: msg.on, id: msg.id } : null;
    case "cmd":
      if (msg.action === "play" || msg.action === "pause") return { t: "cmd", action: msg.action };
      if (msg.action === "seek" && isNum(msg.value) && msg.value >= 0) return { t: "cmd", action: "seek", value: msg.value };
      if (msg.action === "rate" && isNum(msg.value) && msg.value > 0 && msg.value <= 4) {
        return { t: "cmd", action: "rate", value: msg.value };
      }
      return null;
    case "av":
      return typeof msg.id === "string" && typeof msg.cam === "boolean" && typeof msg.mic === "boolean"
        ? { t: "av", id: msg.id, cam: msg.cam, mic: msg.mic }
        : null;
    case "screen":
      return typeof msg.on === "boolean" && typeof msg.id === "string" ? { t: "screen", on: msg.on, id: msg.id } : null;
    case "hb":
      return isVersion(msg.v) && isState(msg.s) ? { t: "hb", v: msg.v, s: msg.s } : null;
    case "file":
      return isFile(msg.file) ? { t: "file", file: msg.file } : null;
    default:
      return null;
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isVersion = (v: unknown): v is Version => isObj(v) && isNum(v.seq) && typeof v.by === "string";
const isState = (v: unknown): v is PlaybackState =>
  isObj(v) && typeof v.paused === "boolean" && isNum(v.position) && v.position >= 0 && isNum(v.rate) && v.rate > 0 && v.rate <= 4;
const isReason = (v: unknown): v is SyncReason =>
  v === "play" || v === "pause" || v === "seek" || v === "rate" || v === "reply";
const isFile = (v: unknown): v is FileInfo =>
  isObj(v) && typeof v.name === "string" && v.name.length < 512 && isNum(v.size) && isNum(v.duration);
