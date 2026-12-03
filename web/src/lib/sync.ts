/**
 * SyncEngine keeps two <video> elements, playing two copies of the same movie
 * on two different computers, at the same point in time.
 *
 * Three ideas make it work:
 *
 * 1. Explicit actions, not media events. The UI calls play()/pause()/seek()
 *    here, and we broadcast them. When applying the partner's action we also
 *    call video.pause() etc., but because we never listen to the video's own
 *    `pause`/`seeked` events to detect user intent, applying a remote action
 *    can never echo back and loop.
 *
 * 2. Versions. Every action gets a Version {seq, by}. A message is applied
 *    only if it's newer than what we have. Simultaneous clicks are settled
 *    the same way on both sides (see compareVersions).
 *
 * 3. One reference clock. Whoever pressed a control last is the "leader" and
 *    sends a heartbeat with its exact position every 2s. The other side
 *    measures its drift against it:
 *      drift > 0.5s   -> jump (seek) to the right spot
 *      drift > 0.12s  -> play 5% faster/slower until caught up (invisible)
 *      otherwise      -> leave it alone
 *    Positions are shifted by half the measured round-trip time, because the
 *    leader kept playing while the message travelled.
 */
import {
  compareVersions,
  type FileInfo,
  type PeerMessage,
  type PlaybackState,
  type SyncReason,
  type Version,
} from "./protocol";
import { Store } from "./store";
import { formatTime } from "./format";

export const HEARTBEAT_MS = 2000;
/** Drift above this is fixed with a seek (a visible jump). */
export const HARD_SYNC_S = 0.5;
/** Drift above this is fixed by briefly changing speed (unnoticeable). */
export const SOFT_SYNC_S = 0.12;
/** Speed change used for soft correction: 5% fixes 0.1s per heartbeat. */
export const NUDGE = 0.05;
/** Files whose lengths differ by more than this are probably different cuts. */
export const MISMATCH_S = 2;

export type Correction =
  | { kind: "none" }
  | { kind: "seek"; to: number }
  | { kind: "nudge"; rate: number }
  | { kind: "settle" }; // stop nudging, back to the chosen speed

/** Where the remote player is *now*, given its report and the one-way latency. */
export function expectedPosition(remote: PlaybackState, oneWayS: number): number {
  return remote.paused ? remote.position : remote.position + oneWayS * remote.rate;
}

/** Pure decision function (unit-tested in sync.test.ts). */
export function planCorrection(
  localPosition: number,
  localPaused: boolean,
  remote: PlaybackState,
  oneWayS: number,
  nudging: boolean,
): Correction {
  const target = expectedPosition(remote, oneWayS);
  const drift = localPosition - target; // positive = we're ahead
  if (Math.abs(drift) > HARD_SYNC_S) return { kind: "seek", to: target };
  if (remote.paused || localPaused) return nudging ? { kind: "settle" } : { kind: "none" };
  if (Math.abs(drift) > SOFT_SYNC_S) {
    return { kind: "nudge", rate: remote.rate * (drift > 0 ? 1 - NUDGE : 1 + NUDGE) };
  }
  // Each heartbeat moves us at most 0.1s (5% of 2s), less than SOFT_SYNC_S,
  // so stopping here can't overshoot to the other side.
  return nudging ? { kind: "settle" } : { kind: "none" };
}

export interface SyncSnapshot {
  local?: FileInfo;
  partner?: FileInfo;
  partnerConnected: boolean;
  /** Seconds the two files' lengths differ by, when that's suspicious. */
  mismatchS?: number;
  /** A remote "play" was blocked by the browser's autoplay rules. */
  needsGesture: boolean;
  /** Short message like "Partner paused"; `id` changes so the UI re-shows it. */
  notice?: { id: number; text: string };
  /** The chosen playback speed. */
  rate: number;
  /** Last measured drift vs the leader, in ms (only on the following side). */
  driftMs?: number;
}

export class SyncEngine extends Store<SyncSnapshot> {
  private video: HTMLVideoElement | null = null;
  private version: Version = { seq: 0, by: "" };
  private nudging = false;
  private noticeId = 0;
  private readonly heartbeat: ReturnType<typeof setInterval>;

  /**
   * @param me      this tab's peer id (tie-breaker for versions)
   * @param send    sends a message over the DataChannel; false if not open
   * @param oneWayS current estimate of one-way latency in seconds
   */
  constructor(
    private readonly me: string,
    private readonly send: (msg: PeerMessage) => boolean,
    private readonly oneWayS: () => number,
  ) {
    super({ partnerConnected: false, needsGesture: false, rate: 1 });
    this.heartbeat = setInterval(() => this.sendHeartbeat(), HEARTBEAT_MS);
  }

  // ---------------------------------------------------------------- wiring

  attach(video: HTMLVideoElement | null): void {
    this.video = video;
    if (video) video.playbackRate = this.state.rate;
  }

  /** The local file's metadata is ready (duration known). */
  fileLoaded(file: FileInfo): void {
    this.set({ local: file, ...this.mismatch(file, this.state.partner) });
    this.send({ t: "file", file });
    // Our version is meaningless for this new file; ask where the partner is.
    this.version = { seq: 0, by: "" };
    this.send({ t: "want-state" });
  }

  onPeerConnected(): void {
    this.set({ partnerConnected: true });
    if (this.state.local) {
      this.send({ t: "file", file: this.state.local });
      this.send({ t: "want-state" });
    }
  }

  onPeerDisconnected(): void {
    this.stopNudge();
    this.set({ partnerConnected: false, partner: undefined, mismatchS: undefined, driftMs: undefined });
  }

  destroy(): void {
    clearInterval(this.heartbeat);
    this.video = null;
  }

  // ---------------------------------------------------------- local actions

  play(): void {
    if (!this.ready()) return;
    this.startPlayback();
    this.broadcast("play");
  }

  pause(): void {
    if (!this.ready()) return;
    this.video!.pause();
    this.broadcast("pause");
  }

  toggle(): void {
    if (this.video?.paused) this.play();
    else this.pause();
  }

  seek(seconds: number): void {
    if (!this.ready()) return;
    this.video!.currentTime = this.clamp(seconds);
    this.broadcast("seek");
  }

  seekBy(delta: number): void {
    if (this.video) this.seek(this.video.currentTime + delta);
  }

  setRate(rate: number): void {
    if (!this.ready()) return;
    this.stopNudge();
    this.video!.playbackRate = rate;
    this.set({ rate });
    this.broadcast("rate");
  }

  /** The user clicked after a remote "play" was blocked by autoplay rules. */
  resumeAfterGesture(): void {
    this.set({ needsGesture: false });
    this.startPlayback();
  }

  // ---------------------------------------------------------- remote input

  handle(msg: PeerMessage): void {
    switch (msg.t) {
      case "file":
        this.set({ partner: msg.file, ...this.mismatch(this.state.local, msg.file) });
        break;

      case "want-state":
        // Only answer if we actually have something to share.
        if (this.ready() && this.version.seq > 0) {
          this.send({ t: "state", v: this.version, s: this.localState(), reason: "reply" });
        }
        break;

      case "state": {
        // Ignore until our own file is loaded; we'll ask with want-state then.
        if (!this.ready() || compareVersions(msg.v, this.version) <= 0) return;
        this.version = msg.v;
        this.apply(msg.s);
        if (msg.reason !== "reply") this.notify(describe(msg.reason, msg.s));
        break;
      }

      case "hb": {
        if (!this.ready()) return;
        const order = compareVersions(msg.v, this.version);
        if (order < 0) return; // stale: our newer action is still in flight
        if (order > 0) {
          // We somehow missed an action: adopt it wholesale.
          this.version = msg.v;
          this.apply(msg.s);
          return;
        }
        this.correctDrift(msg.s);
        break;
      }
    }
  }

  // --------------------------------------------------------------- internals

  private ready(): boolean {
    return this.video !== null && this.state.local !== undefined;
  }

  private localState(): PlaybackState {
    const v = this.video!;
    return { paused: v.paused, position: v.currentTime, rate: this.state.rate };
  }

  /** We acted: bump the version (making us the leader) and tell the partner. */
  private broadcast(reason: SyncReason): void {
    this.version = { seq: this.version.seq + 1, by: this.me };
    this.set({ driftMs: undefined });
    this.send({ t: "state", v: this.version, s: this.localState(), reason });
  }

  private sendHeartbeat(): void {
    if (this.version.by !== this.me || !this.ready() || !this.state.partnerConnected) return;
    this.send({ t: "hb", v: this.version, s: this.localState() });
  }

  /** Make our player match a remote state exactly. */
  private apply(s: PlaybackState): void {
    const v = this.video!;
    this.stopNudge();
    if (s.rate !== this.state.rate) this.set({ rate: s.rate });
    v.playbackRate = s.rate;

    const target = this.clamp(expectedPosition(s, this.oneWayS()));
    // When paused, land on the same frame; when playing, small gaps are left
    // for the heartbeat to smooth out instead of seeking (which stutters).
    if (Math.abs(v.currentTime - target) > (s.paused ? 0.05 : 0.25)) v.currentTime = target;

    if (s.paused) {
      if (!v.paused) v.pause();
    } else if (v.paused) {
      this.startPlayback();
    }
  }

  private correctDrift(remote: PlaybackState): void {
    const v = this.video!;
    if (remote.paused !== v.paused && !v.ended) {
      this.apply(remote); // e.g. our play() was blocked; try again
      return;
    }
    const oneWay = this.oneWayS();
    const drift = v.currentTime - expectedPosition(remote, oneWay);
    this.set({ driftMs: Math.round(drift * 1000) });

    const c = planCorrection(v.currentTime, v.paused, remote, oneWay, this.nudging);
    switch (c.kind) {
      case "seek":
        this.stopNudge();
        v.currentTime = this.clamp(c.to);
        break;
      case "nudge":
        this.nudging = true;
        v.playbackRate = c.rate;
        break;
      case "settle":
        this.stopNudge();
        break;
    }
  }

  private stopNudge(): void {
    this.nudging = false;
    if (this.video) this.video.playbackRate = this.state.rate;
  }

  private startPlayback(): void {
    this.video?.play().catch((err: DOMException) => {
      // Browsers block play() without a recent click on the page; ask for one.
      if (err.name === "NotAllowedError") this.set({ needsGesture: true });
      // AbortError just means a pause() arrived before playback started. Fine.
    });
  }

  private clamp(t: number): number {
    const d = this.video?.duration;
    const max = d && Number.isFinite(d) ? Math.max(0, d - 0.05) : Infinity;
    return Math.min(Math.max(0, t), max);
  }

  private mismatch(a?: FileInfo, b?: FileInfo): Pick<SyncSnapshot, "mismatchS"> {
    if (!a || !b) return { mismatchS: undefined };
    const diff = Math.abs(a.duration - b.duration);
    return { mismatchS: diff > MISMATCH_S ? diff : undefined };
  }

  private notify(text: string): void {
    this.set({ notice: { id: ++this.noticeId, text } });
  }
}

function describe(reason: SyncReason, s: PlaybackState): string {
  switch (reason) {
    case "play":
      return "Partner pressed play";
    case "pause":
      return "Partner paused";
    case "seek":
      return `Partner jumped to ${formatTime(s.position)}`;
    case "rate":
      return `Partner set speed to ${s.rate}×`;
    case "reply":
      return "";
  }
}
