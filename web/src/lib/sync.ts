/**
 * SyncEngine: watching the same movie together.
 *
 * Two ways to watch, chosen automatically:
 *
 *  STREAM MODE (one person has the file). The "host" plays the file locally
 *  and sends what the <video> shows as a live WebRTC stream
 *  (video.captureStream()). The "viewer" watches that stream. The viewer's
 *  buttons send a "cmd" to the host, and the host applies it to the real
 *  movie. The host sends heartbeats so the viewer's controls show the right
 *  time.
 *
 *  SYNC MODE (both have the file). Each plays their own copy at full quality
 *  and only control messages cross the network. If the viewer loads the file
 *  too, the host stops streaming and the engine switches to this mode.
 *
 * How sync mode keeps the players together:
 *  1. Explicit actions, not media events. The UI calls play()/pause()/seek().
 *     We never listen to the <video>'s own events to detect intent, so
 *     applying the partner's action can't echo back in a loop.
 *  2. Versions. Each action gets a Version {seq, by}. Only newer versions are
 *     applied; simultaneous clicks resolve the same way on both sides.
 *  3. One reference clock. Whoever acted last sends a heartbeat every 2s.
 *     The other side measures drift against it (shifted by half the
 *     round-trip time, since the leader kept playing while the message
 *     travelled):
 *       drift > 0.5s   -> seek to the right spot
 *       drift > 0.12s  -> play 5% faster/slower until caught up (invisible)
 *       otherwise      -> leave it alone
 */
import {
  compareVersions,
  type CommandAction,
  type FileInfo,
  type PeerMessage,
  type PlaybackState,
  type SyncReason,
  type Version,
} from "./protocol";
import { Store } from "./store";
import { formatTime } from "./format";
import { BUFFER_NEAR_MS } from "./buffer";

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

/** Where the remote player is *now*, given its report and the time since. */
export function expectedPosition(remote: PlaybackState, elapsedS: number): number {
  return remote.paused ? remote.position : remote.position + elapsedS * remote.rate;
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
  /** Last measured drift vs the leader, in ms (sync mode, following side). */
  driftMs?: number;
  /** Stream mode, host side: my movie is being sent to the partner. */
  streamingOut: boolean;
  /** Stream mode, viewer side: the partner's live movie. */
  partnerMovie?: MediaStream;
  /** Stream mode, viewer side: the host's last reported state, and when it arrived. */
  mirror?: { s: PlaybackState; at: number };
}

export interface SyncEngineOptions {
  /** This tab's peer id (tie-breaker for versions). */
  me: string;
  /** Sends over the DataChannel; returns false if it isn't open. */
  send(msg: PeerMessage): boolean;
  /** Current estimate of one-way latency, in seconds. */
  oneWayS(): number;
  /** Id of the MediaStream our movie tracks are sent in. */
  movieStreamId: string;
  /** Start (stream) or stop (null) sending our movie to the partner. */
  setOutgoingMovie(stream: MediaStream | null): void;
  /** Video frames encoded so far for the outgoing movie (undefined if unknown). */
  movieFramesEncoded(): Promise<number | undefined>;
}

/** How often to check that movie frames are really going out. */
const FLOW_CHECK_MS = 1500;

type CapturableVideo = HTMLVideoElement & {
  captureStream?(): MediaStream;
  mozCaptureStream?(): MediaStream; // Firefox's older name
  requestVideoFrameCallback?(cb: () => void): number;
};

export class SyncEngine extends Store<SyncSnapshot> {
  private video: HTMLVideoElement | null = null;
  private version: Version = { seq: 0, by: "" };
  private nudging = false;
  private noticeId = 0;
  private captured: MediaStream | null = null;
  private partnerStream: { on: boolean; id: string } = { on: false, id: "" };
  private readonly remoteStreams = new Map<string, MediaStream>();
  private readonly remoteReceivers = new Map<string, RTCRtpReceiver[]>();
  /** Viewer side: how much incoming movie to hold in reserve (see buffer.ts). */
  private bufferMs = BUFFER_NEAR_MS;
  /** Canvas fallback for the outgoing video (see startRelay). */
  private relay: { track: MediaStreamTrack; stop(): void } | null = null;
  private flow = { last: -1, stalls: 0 };
  private readonly timers: ReturnType<typeof setInterval>[];

  constructor(private readonly opts: SyncEngineOptions) {
    super({ partnerConnected: false, needsGesture: false, rate: 1, streamingOut: false });
    this.timers = [
      setInterval(() => this.sendHeartbeat(), HEARTBEAT_MS),
      setInterval(() => void this.checkVideoFlow(), FLOW_CHECK_MS),
    ];
  }

  // ---------------------------------------------------------------- wiring

  attach(video: HTMLVideoElement | null): void {
    this.video = video;
    if (video) video.playbackRate = this.state.rate;
  }

  /** The local file's metadata is ready (duration known). */
  fileLoaded(file: FileInfo): void {
    this.set({ local: file, ...this.mismatch(file, this.state.partner) });
    this.recapture();
    this.opts.send({ t: "file", file });
    // Our version is meaningless for this new file; ask where the partner is.
    this.version = { seq: 0, by: "" };
    this.opts.send({ t: "want-state" });
    this.updateStreaming();
  }

  onPeerConnected(): void {
    this.set({ partnerConnected: true });
    if (this.state.local) {
      this.opts.send({ t: "file", file: this.state.local });
      this.opts.send({ t: "want-state" });
    }
    this.updateStreaming();
  }

  onPeerDisconnected(): void {
    this.stopNudge();
    this.partnerStream = { on: false, id: "" };
    this.remoteStreams.clear();
    this.remoteReceivers.clear();
    this.set({
      partnerConnected: false,
      partner: undefined,
      mismatchS: undefined,
      driftMs: undefined,
      partnerMovie: undefined,
      mirror: undefined,
    });
    this.updateStreaming();
  }

  /** A media track arrived from the partner (movie or webcam; we keep the movie). */
  addRemoteStream(stream: MediaStream, receiver: RTCRtpReceiver): void {
    this.remoteStreams.set(stream.id, stream);
    this.remoteReceivers.set(stream.id, [...(this.remoteReceivers.get(stream.id) ?? []), receiver]);
    this.refreshPartnerMovie();
  }

  destroy(): void {
    for (const t of this.timers) clearInterval(t);
    this.stopRelay();
    this.captured?.getTracks().forEach((t) => t.stop());
    this.video = null;
  }

  // ---------------------------------------------------------- local actions

  /** Watching the partner's stream (we have no file of our own). */
  get viewing(): boolean {
    return !this.state.local && this.state.partnerMovie !== undefined;
  }

  play(): void {
    if (this.viewing) return this.request("play");
    if (!this.ready()) return;
    this.startPlayback();
    this.broadcast("play");
  }

  pause(): void {
    if (this.viewing) return this.request("pause");
    if (!this.ready()) return;
    this.video!.pause();
    this.broadcast("pause");
  }

  toggle(): void {
    const paused = this.viewing ? (this.state.mirror?.s.paused ?? true) : (this.video?.paused ?? true);
    if (paused) this.play();
    else this.pause();
  }

  seek(seconds: number): void {
    if (this.viewing) return this.request("seek", Math.max(0, seconds));
    if (!this.ready()) return;
    this.video!.currentTime = this.clamp(seconds);
    this.broadcast("seek");
  }

  seekBy(delta: number): void {
    this.seek(this.position() + delta);
  }

  setRate(rate: number): void {
    if (this.viewing) return this.request("rate", rate);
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

  /** Current movie time: our own player's, or (viewing) the host's, projected forward. */
  position(): number {
    if (!this.viewing) return this.video?.currentTime ?? 0;
    const m = this.state.mirror;
    if (!m) return 0;
    return expectedPosition(m.s, (performance.now() - m.at) / 1000 + this.opts.oneWayS());
  }

  // ---------------------------------------------------------- remote input

  handle(msg: PeerMessage): void {
    switch (msg.t) {
      case "file":
        this.set({ partner: msg.file, ...this.mismatch(this.state.local, msg.file) });
        this.updateStreaming(); // partner has the file too: switch to sync mode
        break;

      case "stream":
        this.partnerStream = { on: msg.on, id: msg.id };
        this.refreshPartnerMovie();
        break;

      case "cmd":
        this.runCommand(msg.action, msg.value);
        break;

      case "want-state":
        // Only answer if we actually have something to share.
        if (this.ready() && this.version.seq > 0) {
          this.opts.send({ t: "state", v: this.version, s: this.localState(), reason: "reply" });
        }
        break;

      case "state": {
        if (!this.ready()) {
          // Viewer: just remember where the host is, for our controls.
          this.mirror(msg.s);
          if (msg.reason !== "reply" && !msg.requested) this.notify(describe(msg.reason, msg.s));
          return;
        }
        if (compareVersions(msg.v, this.version) <= 0) return;
        this.version = msg.v;
        this.apply(msg.s);
        if (msg.reason !== "reply") this.notify(describe(msg.reason, msg.s));
        break;
      }

      case "hb": {
        if (!this.ready()) {
          this.mirror(msg.s);
          return;
        }
        if (this.state.streamingOut) return; // we're the host; the viewer has no clock to follow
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

  /** Viewer: ask the host to do something. */
  private request(action: CommandAction, value?: number): void {
    this.opts.send({ t: "cmd", action, value });
  }

  /** Host: the viewer asked for something. Do it, as if pressed here. */
  private runCommand(action: CommandAction, value?: number): void {
    if (!this.ready()) return;
    const v = this.video!;
    switch (action) {
      case "play":
        this.startPlayback();
        break;
      case "pause":
        v.pause();
        break;
      case "seek":
        v.currentTime = this.clamp(value ?? v.currentTime);
        break;
      case "rate":
        this.stopNudge();
        v.playbackRate = value ?? 1;
        this.set({ rate: value ?? 1 });
        break;
    }
    const reason = action as SyncReason;
    this.broadcast(reason, true);
    this.notify(describe(reason, this.localState()));
  }

  /** We acted: bump the version (making us the leader) and tell the partner. */
  private broadcast(reason: SyncReason, requested = false): void {
    this.version = { seq: this.version.seq + 1, by: this.opts.me };
    this.set({ driftMs: undefined });
    this.opts.send({ t: "state", v: this.version, s: this.localState(), reason, requested });
  }

  private sendHeartbeat(): void {
    // The leader beats in sync mode; the host always beats in stream mode.
    const leader = this.version.by === this.opts.me || this.state.streamingOut;
    if (!leader || !this.ready() || !this.state.partnerConnected) return;
    this.opts.send({ t: "hb", v: this.version, s: this.localState() });
  }

  private mirror(s: PlaybackState): void {
    this.set({ mirror: { s, at: performance.now() }, rate: s.rate });
  }

  // ---- stream mode (host side)

  /** Stream exactly when we have the file, the partner is here, and they don't. */
  private updateStreaming(): void {
    const should = this.ready() && this.state.partnerConnected && !this.state.partner;
    if (should && !this.state.streamingOut) {
      // Capturing before the first frame is decoded gives Chrome a video track
      // that never produces frames (audio works, picture stays black). So wait
      // for HAVE_CURRENT_DATA (readyState 2, the `loadeddata` event).
      const v = this.video!;
      if (v.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        v.addEventListener("loadeddata", () => this.updateStreaming(), { once: true });
        return;
      }
      this.captured ??= this.capture();
      if (!this.captured) {
        this.notify("This browser can't stream your movie. Use Chrome or Edge, or both pick the same file.");
        return;
      }
      this.set({ streamingOut: true });
      this.pushOutgoing();
      this.opts.send({ t: "stream", on: true, id: this.opts.movieStreamId });
      this.sendHeartbeat(); // give the viewer's controls a starting point now
    } else if (!should && this.state.streamingOut) {
      this.stopRelay();
      this.opts.setOutgoingMovie(null);
      this.set({ streamingOut: false });
      this.opts.send({ t: "stream", on: false, id: this.opts.movieStreamId });
    }
  }

  /**
   * captureStream() turns whatever the <video> is playing into a live
   * MediaStream (decoded frames + audio), the same kind of object a webcam
   * gives you, so it can be sent over WebRTC.
   */
  private capture(): MediaStream | null {
    const v = this.video as CapturableVideo | null;
    let stream: MediaStream | null = null;
    try {
      stream = v?.captureStream?.() ?? v?.mozCaptureStream?.() ?? null;
    } catch {
      return null;
    }
    // Tracks can appear a moment after capture starts (e.g. audio once
    // decoding begins). Re-send whenever the set of tracks changes.
    stream?.addEventListener("addtrack", () => {
      if (this.state.streamingOut && this.captured === stream) this.pushOutgoing();
    });
    return stream;
  }

  /** Send the captured movie, with the canvas relay's video instead if it's active. */
  private pushOutgoing(): void {
    if (!this.relay) return this.opts.setOutgoingMovie(this.captured);
    const audio = this.captured?.getAudioTracks() ?? [];
    this.opts.setOutgoingMovie(new MediaStream([this.relay.track, ...audio]));
  }

  /**
   * Watchdog: is the movie's picture actually being sent? For some files
   * (notably VP9 .webm), Chrome/Edge capture the video fine (it even shows in
   * a local preview) but no frames ever reach the WebRTC encoder: the partner
   * hears the movie but sees black. If frames stop while playing, switch to
   * the canvas relay.
   */
  private async checkVideoFlow(): Promise<void> {
    const v = this.video;
    if (!this.state.streamingOut || this.relay || !v || v.paused) {
      this.flow = { last: -1, stalls: 0 };
      return;
    }
    const frames = await this.opts.movieFramesEncoded();
    if (frames === undefined) return;
    this.flow.stalls = frames === this.flow.last ? this.flow.stalls + 1 : 0;
    this.flow.last = frames;
    if (this.flow.stalls >= 2) this.startRelay();
  }

  /**
   * Fallback: copy every movie frame onto a hidden canvas and stream the
   * canvas instead (canvas streams always encode). requestVideoFrameCallback
   * fires once per new movie frame, so we draw exactly when there's
   * something new. Costs some CPU, so it's only used when needed.
   */
  private startRelay(): void {
    const v = this.video as CapturableVideo | null;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!v || !ctx) return;
    let alive = true;
    const draw = () => {
      if (!alive) return;
      if (v.videoWidth && (canvas.width !== v.videoWidth || canvas.height !== v.videoHeight)) {
        canvas.width = v.videoWidth;
        canvas.height = v.videoHeight;
      }
      if (canvas.width) ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(draw);
      else requestAnimationFrame(draw);
    };
    draw();
    const track = canvas.captureStream(30).getVideoTracks()[0];
    this.relay = {
      track,
      stop: () => {
        alive = false;
        track.stop();
      },
    };
    this.pushOutgoing();
  }

  private stopRelay(): void {
    this.relay?.stop();
    this.relay = null;
    this.flow = { last: -1, stalls: 0 };
  }

  /** A new file was loaded into the same <video>: capture it afresh. */
  private recapture(): void {
    const old = this.captured;
    this.captured = null;
    this.stopRelay(); // the new file may stream directly
    if (this.state.streamingOut) {
      this.captured = this.capture();
      this.pushOutgoing();
    }
    old?.getTracks().forEach((t) => t.stop());
  }

  // ---- stream mode (viewer side)

  /** Change how much incoming movie is held in reserve (see buffer.ts). */
  setStreamBuffer(ms: number): void {
    if (ms === this.bufferMs) return;
    this.bufferMs = ms;
    this.refreshPartnerMovie();
  }

  private refreshPartnerMovie(): void {
    const stream = this.partnerStream.on ? this.remoteStreams.get(this.partnerStream.id) : undefined;
    // Same buffer on audio and video keeps them lip-synced.
    for (const r of stream ? (this.remoteReceivers.get(stream.id) ?? []) : []) {
      (r as RTCRtpReceiver & { jitterBufferTarget?: number }).jitterBufferTarget = this.bufferMs;
    }
    if (stream !== this.state.partnerMovie) this.set({ partnerMovie: stream, ...(stream ? {} : { mirror: undefined }) });
  }

  // ---- sync mode

  /** Make our player match a remote state exactly. */
  private apply(s: PlaybackState): void {
    const v = this.video!;
    this.stopNudge();
    if (s.rate !== this.state.rate) this.set({ rate: s.rate });
    v.playbackRate = s.rate;

    const target = this.clamp(expectedPosition(s, this.opts.oneWayS()));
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
    const oneWay = this.opts.oneWayS();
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
    if (text) this.set({ notice: { id: ++this.noticeId, text } });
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
