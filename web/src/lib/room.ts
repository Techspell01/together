/**
 * RoomConnection: the brain of a room, kept out of React on purpose.
 *
 * It owns the signaling client and (while the partner is present) one
 * PeerSession, and turns their events into one simple `RoomSnapshot` that
 * the UI renders. React subscribes via useSyncExternalStore (see useRoom.ts).
 *
 * Status flow:
 *   connecting ──► waiting ──► linking ──► connected
 *                    ▲            │            │
 *                    └── partner left ─────────┘
 *   Any step can end in `error` (room-level, e.g. full) or `failed` (P2P path).
 *
 * Recovery (Phase 5):
 *  - Stuck on "linking" for LINK_TIMEOUT_MS: one side (the "leader", chosen
 *    by comparing peer ids so the two never both do it) throws its connection
 *    away, tells the partner to do the same with a `reset` signal, and starts
 *    fresh. Up to MAX_RESETS times, then we show `failed`.
 *  - Connected but no pong for UNSTABLE_MS: flag `unstable` so the UI can say
 *    "connection is unstable" instead of silently freezing.
 */
import { randomId, rememberRoom, tabPeerId } from "./ids";
import { forceRelay, getIceServers, hasTurn } from "./iceServers";
import { streamBufferMs } from "./buffer";
import { classifyRelayErrors, loadMyRelay, toIceServer, type RelayProblem } from "./myRelay";
import { CAM_PROFILE, MOVIE_PROFILE, PeerSession, SCREEN_PROFILE, type RouteKind, type VideoStats } from "./peer";
import { ScreenShare } from "./screen";
import { CallEngine } from "./call";
import type { PeerMessage } from "./protocol";
import { generateRoomCode } from "./roomCode";
import { SyncEngine } from "./sync";
import {
  WebSocketSignaling,
  type PeerRef,
  type RoomError,
  type SignalingClient,
  type SignalingFactory,
  type SignalingStatus,
} from "./signaling";

export type RoomStatus = "connecting" | "waiting" | "linking" | "connected" | "failed" | "error";

export interface RoomSnapshot {
  code: string;
  status: RoomStatus;
  error?: RoomError;
  signaling: SignalingStatus;
  /** The partner was here and left (shown while waiting). */
  partnerLeft: boolean;
  rttMs?: number;
  route?: RouteKind;
  /** Live quality of the movie stream we send ("out") or watch ("in"). */
  movieStats?: VideoStats & { direction: "out" | "in" };
  /** Hearts received; the UI animates whenever this changes. */
  nudges: number;
  /** The server gave us a TURN relay to fall back on. */
  turn: boolean;
  /** `?relay=1`: all traffic forced through TURN (for testing the relay). */
  relayOnly: boolean;
  /** Which connection attempt this is (2+ after an automatic restart). */
  attempt: number;
  /** Connected, but the partner has stopped answering pings. */
  unstable: boolean;
  /** This person uses their own relay (saved in this browser). */
  ownRelay: boolean;
  /** A relay refused us: wrong login, or out of free data. */
  relayIssue?: RelayProblem;
  /** Reserve held for the partner's movie/screen (bigger on long routes). */
  streamBufferMs: number;
}

const PING_INTERVAL_MS = 2000;
const LINK_TIMEOUT_MS = 12_000;
const MAX_RESETS = 2;
const UNSTABLE_MS = 6000;
const WATCHDOG_MS = 1000;
const ROUTE_REFRESH_MS = 10_000;
const MAX_CREATE_ATTEMPTS = 3;

const defaultFactory: SignalingFactory = (opts) => new WebSocketSignaling(opts);

export class RoomConnection {
  private snapshot: RoomSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly self: PeerRef = { peerId: tabPeerId(), epoch: randomId() };
  private signaling: SignalingClient | null = null;
  private session: PeerSession | null = null;
  private remote: PeerRef | null = null;
  private createAttempts = 0;
  private timers: ReturnType<typeof setInterval>[] = [];
  private left = false;
  /** Smoothed round-trip time; half of it estimates one-way latency for sync. */
  private rttSmoothMs: number | undefined;
  /** TURN servers from the signaling server's welcome message. */
  private iceFromServer: RTCIceServer[] = [];
  /** When we started (re)trying to reach the partner; null once connected. */
  private linkSince: number | null = null;
  private resets = 0;
  /** Connection attempt number, stamped on every signal (see Signal in signaling.ts). */
  private gen = 0;
  private lastPongAt = 0;
  private readonly watchdogTimer: ReturnType<typeof setInterval>;
  /** Keeps the two video players in step (Phase 2). */
  readonly sync: SyncEngine;
  /**
   * Stable wrapper for our outgoing movie tracks. Its id travels with them,
   * so the partner can tell the movie apart from webcam tracks.
   */
  private readonly movieContainer = new MediaStream();
  private readonly camContainer = new MediaStream();
  private readonly screenContainer = new MediaStream();
  /** Screen sharing, both directions (Phase 4). */
  readonly screen: ScreenShare;
  /** Our webcam/mic and the partner's (Phase 3). */
  readonly call: CallEngine;

  /** Make a brand-new room with a fresh random code. */
  static create(factory = defaultFactory): RoomConnection {
    return new RoomConnection(generateRoomCode(), "create", factory);
  }

  /** Join (or, after a refresh, rejoin) an existing room. */
  static join(code: string, factory = defaultFactory): RoomConnection {
    return new RoomConnection(code, "join", factory);
  }

  private constructor(
    code: string,
    private readonly intent: "create" | "join",
    private readonly factory: SignalingFactory,
  ) {
    this.snapshot = {
      code,
      status: "connecting",
      signaling: "connecting",
      partnerLeft: false,
      nudges: 0,
      turn: false,
      relayOnly: forceRelay(),
      attempt: 1,
      unstable: false,
      ownRelay: loadMyRelay() !== null,
      streamBufferMs: streamBufferMs(undefined, undefined),
    };
    this.sync = new SyncEngine({
      me: this.self.peerId,
      send: (msg) => this.session?.send(msg) ?? false,
      oneWayS: () => (this.rttSmoothMs ?? 0) / 2000,
      movieStreamId: this.movieContainer.id,
      setOutgoingMovie: (stream) => this.session?.setOutgoing("movie", stream, this.movieContainer, MOVIE_PROFILE),
      movieFramesEncoded: async () => this.session?.movieFramesEncoded(),
    });
    this.call = new CallEngine({
      send: (msg) => this.session?.send(msg) ?? false,
      camStreamId: this.camContainer.id,
      setOutgoingCam: (stream) => this.session?.setOutgoing("cam", stream, this.camContainer, CAM_PROFILE),
    });
    this.screen = new ScreenShare({
      send: (msg) => this.session?.send(msg) ?? false,
      streamId: this.screenContainer.id,
      setOutgoing: (stream) => this.session?.setOutgoing("screen", stream, this.screenContainer, SCREEN_PROFILE),
    });
    this.watchdogTimer = setInterval(() => this.watchdog(), WATCHDOG_MS);
    this.connectSignaling();
  }

  // ---- React glue (useSyncExternalStore contract) ----
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getSnapshot = (): RoomSnapshot => this.snapshot;

  // ---- actions ----
  sendNudge(): boolean {
    return this.session?.send({ t: "nudge" }) ?? false;
  }

  /**
   * Re-read "Use your own relay" (call after it's saved or removed). It's used
   * from the next connection attempt; pass `reconnect` to apply it right away.
   */
  refreshRelaySettings(reconnect = false): void {
    this.set({ ownRelay: loadMyRelay() !== null, turn: hasTurn(this.currentIceServers()), relayIssue: undefined });
    if (reconnect && this.remote) this.retry();
  }

  /** STUN + your own relay if you saved one, else the shared relay. */
  private currentIceServers(): RTCIceServer[] {
    const own = loadMyRelay();
    return getIceServers(this.iceFromServer, own ? toIceServer(own) : null);
  }

  /** "Try again": restart the connection on both sides (either side may ask). */
  retry(): void {
    const peer = this.remote;
    if (!peer) return;
    this.resets = 0; // the watchdog may keep retrying after a manual try too
    this.gen++;
    this.set({ attempt: this.snapshot.attempt + 1 });
    this.signaling?.send({ reset: true, gen: this.gen });
    this.startSession(peer);
  }

  /**
   * Plain-text report for the "Connection details" panel. Nothing is sent
   * anywhere: the user can copy it and share it when asking for help. It
   * contains no names, room content or IP addresses, just states and counts.
   */
  async diagnostics(): Promise<string> {
    const s = this.snapshot;
    const sync = this.sync.getSnapshot();
    const av = this.call.getSnapshot();
    const screen = this.screen.getSnapshot();
    const peer = this.session ? await this.session.diagnostics() : null;
    const lines = [
      `Together diagnostics — ${new Date().toISOString()}`,
      `browser: ${navigator.userAgent}`,
      `room: status=${s.status} signaling=${s.signaling} attempt=${s.attempt} unstable=${s.unstable} turn=${s.turn} relayOnly=${s.relayOnly} ownRelay=${s.ownRelay} relayIssue=${s.relayIssue ?? "-"} streamBufferMs=${s.streamBufferMs}`,
      `partner present: ${this.remote ? "yes" : "no"}  rtt: ${s.rttMs ?? "-"} ms`,
      peer ? `peer: ${JSON.stringify(peer)}` : "peer: (no connection object)",
      `movie: local=${sync.local ? "loaded" : "none"} partnerFile=${sync.partner ? "yes" : "no"} streamingOut=${sync.streamingOut} watchingPartner=${Boolean(sync.partnerMovie)}`,
      `call: local=${av.local ? `${av.local.getVideoTracks().length}v/${av.local.getAudioTracks().length}a` : "off"} cam=${av.camOn} mic=${av.micOn} partnerStream=${Boolean(av.partnerStream)} partnerCam=${av.partnerCam}${av.error ? ` error="${av.error}"` : ""}`,
      `screen: sharing=${Boolean(screen.sharing)} partnerSharing=${Boolean(screen.partnerScreen)}`,
    ];
    return lines.join("\n");
  }

  leave(): void {
    this.left = true;
    clearInterval(this.watchdogTimer);
    this.endSession();
    this.sync.destroy();
    this.call.destroy();
    this.screen.destroy();
    this.signaling?.close();
    this.signaling = null;
    rememberRoom(null);
  }

  // ---- internals ----
  private set(patch: Partial<RoomSnapshot>): void {
    // A new object each time: useSyncExternalStore re-renders on identity change.
    this.snapshot = { ...this.snapshot, ...patch };
    for (const l of this.listeners) l();
  }

  private connectSignaling(): void {
    this.signaling = this.factory({
      code: this.snapshot.code,
      self: this.self,
      intent: this.intent,
      handlers: {
        onStatus: (signaling) => !this.left && this.set({ signaling }),
        onWelcome: (peers, iceServers) => {
          rememberRoom(this.snapshot.code);
          this.iceFromServer = iceServers;
          this.refreshRelaySettings();
          if (peers[0]) this.partnerPresent(peers[0]);
          else if (this.session) this.partnerGone(); // they left while our socket was down
          else this.set({ status: "waiting" });
        },
        onPeerJoined: (peer) => this.partnerPresent(peer),
        onPeerLeft: (peer) => {
          if (peer.peerId === this.remote?.peerId) this.partnerGone();
        },
        onSignal: (from, data) => {
          // Ignore signals from an older page load of the partner: they belong
          // to a connection that no longer exists.
          if (from.peerId !== this.remote?.peerId || from.epoch !== this.remote.epoch) return;
          if ("reset" in data) {
            // The leader restarted its side of a stuck connection: match it.
            this.gen = data.gen ?? this.gen + 1;
            this.set({ attempt: this.snapshot.attempt + 1 });
            this.startSession(this.remote);
            return;
          }
          // A leftover from an abandoned attempt (sent just before the reset
          // crossed over): feeding it to the new connection would tangle it.
          if ((data.gen ?? 0) !== this.gen) return;
          this.session?.handleSignal(data);
        },
        onError: (error) => {
          if (error === "taken" && this.intent === "create" && ++this.createAttempts < MAX_CREATE_ATTEMPTS) {
            // ~1-in-a-million collision with a live room: just roll a new code.
            this.set({ code: generateRoomCode() });
            this.connectSignaling();
            return;
          }
          this.endSession();
          this.set({ status: "error", error });
        },
      },
    });
  }

  /** The partner is in the room: connect to them, unless we already are. */
  private partnerPresent(peer: PeerRef): void {
    const same = this.remote && peer.peerId === this.remote.peerId && peer.epoch === this.remote.epoch;
    // Same page load as before, and our P2P link is still up: only the
    // signaling socket blipped, so keep the working connection.
    if (same && this.session && this.snapshot.status !== "failed") return;

    // Otherwise the partner is new or reloaded their page; their old
    // connection is gone, so start a clean one. A fresh page starts counting
    // attempts from 0, so we do too.
    this.resets = 0;
    this.gen = 0;
    this.set({ attempt: 1 });
    this.startSession(peer);
  }

  /** (Re)build the peer connection to `peer` from scratch. */
  private startSession(peer: PeerRef): void {
    this.endSession();
    this.remote = peer;
    this.linkSince = Date.now();
    this.set({ status: "linking", partnerLeft: false, rttMs: undefined, route: undefined, unstable: false });

    const gen = this.gen;
    const session = new PeerSession({
      // Deterministic and opposite on the two sides: exactly one is polite.
      polite: this.self.peerId < peer.peerId,
      iceServers: this.currentIceServers(),
      iceTransportPolicy: this.snapshot.relayOnly ? "relay" : "all",
      // Captured once: a late message from this connection keeps its own
      // attempt number even after a newer attempt has started.
      sendSignal: (data) => this.signaling?.send({ ...data, gen }),
      onMessage: (msg) => this.onPeerMessage(msg),
      onIceServerError: (code, url) => {
        if (this.session !== session || !/^turns?:/i.test(url)) return;
        const issue = classifyRelayErrors([code]);
        if (issue !== "unreachable") this.set({ relayIssue: issue });
      },
      onTrack: (stream, receiver) => {
        this.sync.addRemoteStream(stream, receiver);
        this.call.addRemoteStream(stream);
        this.screen.addRemoteStream(stream, receiver);
      },
      onChannelOpen: () => {
        this.linkSince = null;
        this.resets = 0;
        this.lastPongAt = Date.now();
        this.set({ status: "connected", unstable: false });
        this.startTimers();
        this.sync.onPeerConnected();
        this.call.onPeerConnected();
        this.screen.onPeerConnected();
      },
      onChannelClose: () => {
        if (this.session !== session) return;
        this.linkSince = Date.now();
        this.set({ status: "linking" });
        this.sync.onPeerDisconnected();
      },
      onConnectionState: (state) => {
        if (this.session !== session) return;
        // "disconnected" is often temporary (Wi-Fi hiccup); ICE may recover.
        if (state === "disconnected" && this.snapshot.status === "connected") this.set({ unstable: true });
        if (state === "failed") this.set({ status: "failed" });
        else if (state === "connected") {
          this.set({ unstable: false, ...(this.snapshot.status === "failed" ? { status: "connected" as const } : {}) });
        }
      },
    });
    this.session = session;
  }

  /** Runs every second: restart a connection that's stuck, flag a silent partner. */
  private watchdog(): void {
    const { status } = this.snapshot;
    const now = Date.now();

    if (status === "connected" && !this.snapshot.unstable && now - this.lastPongAt > UNSTABLE_MS) {
      this.set({ unstable: true });
    }

    const peer = this.remote;
    if (!peer || this.linkSince === null || (status !== "linking" && status !== "failed")) return;
    if (this.snapshot.relayOnly && !this.snapshot.turn) {
      if (status !== "failed") this.set({ status: "failed" }); // can't ever work: say so now
      return;
    }
    const stuckFor = now - this.linkSince;
    // Exactly one side drives restarts, or the two would keep resetting each
    // other's fresh attempts. The other side waits for its `reset` signal.
    const leader = this.self.peerId > peer.peerId;
    if (leader && stuckFor > LINK_TIMEOUT_MS) {
      if (this.resets < MAX_RESETS) {
        this.resets++;
        this.gen++;
        this.set({ attempt: this.snapshot.attempt + 1 });
        this.signaling?.send({ reset: true, gen: this.gen });
        this.startSession(peer);
      } else if (status !== "failed") {
        this.set({ status: "failed" });
      }
    } else if (!leader && stuckFor > LINK_TIMEOUT_MS + 4000 && status !== "failed") {
      this.set({ status: "failed" }); // the leader has stopped retrying
    }
  }

  /** Bigger reserve for the partner's movie on long or relayed routes (buffer.ts). */
  private adaptStreamBuffer(): void {
    const ms = streamBufferMs(this.snapshot.route, this.snapshot.rttMs);
    if (ms === this.snapshot.streamBufferMs) return;
    this.set({ streamBufferMs: ms });
    this.sync.setStreamBuffer(ms);
    this.screen.setStreamBuffer(ms);
  }

  private partnerGone(): void {
    this.endSession();
    this.set({ status: "waiting", partnerLeft: true, rttMs: undefined, route: undefined });
  }

  private endSession(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.session?.close();
    this.session = null;
    this.remote = null;
    this.linkSince = null;
    this.rttSmoothMs = undefined;
    this.sync.onPeerDisconnected();
    this.call.onPeerDisconnected();
    this.screen.onPeerDisconnected();
    if (this.snapshot.movieStats) this.set({ movieStats: undefined });
  }

  private startTimers(): void {
    for (const t of this.timers) clearInterval(t);
    const ping = () => this.session?.send({ t: "ping", at: performance.now() });
    const route = async () => {
      const r = await this.session?.getRoute();
      if (!r) return;
      if (r !== this.snapshot.route) this.set({ route: r });
      this.adaptStreamBuffer();
    };
    const quality = async () => {
      const sync = this.sync.getSnapshot();
      const incoming = sync.partnerMovie?.getVideoTracks()[0];
      let movieStats: RoomSnapshot["movieStats"];
      if (sync.streamingOut) {
        const s = await this.session?.videoStats({ slot: "movie" });
        if (s) movieStats = { ...s, direction: "out" };
      } else if (incoming) {
        const s = await this.session?.videoStats({ trackId: incoming.id });
        if (s) movieStats = { ...s, direction: "in" };
      }
      this.set({ movieStats });
    };
    ping();
    void route();
    this.timers = [
      setInterval(ping, PING_INTERVAL_MS),
      setInterval(route, ROUTE_REFRESH_MS),
      setInterval(() => void quality(), PING_INTERVAL_MS),
    ];
  }

  private onPeerMessage(msg: PeerMessage): void {
    switch (msg.t) {
      case "ping":
        this.session?.send({ t: "pong", at: msg.at });
        break;
      case "pong": {
        // `at` is our own clock, echoed back, so no clock sync is needed.
        const sample = performance.now() - msg.at;
        this.lastPongAt = Date.now();
        if (this.snapshot.unstable) this.set({ unstable: false });
        // Exponential moving average: one slow ping shouldn't jerk the sync.
        this.rttSmoothMs = this.rttSmoothMs === undefined ? sample : 0.8 * this.rttSmoothMs + 0.2 * sample;
        this.set({ rttMs: Math.round(this.rttSmoothMs) });
        this.adaptStreamBuffer();
        break;
      }
      case "nudge":
        this.set({ nudges: this.snapshot.nudges + 1 });
        break;
      case "av":
        this.call.handle(msg);
        break;
      case "screen":
        this.screen.handle(msg);
        break;
      default:
        this.sync.handle(msg); // playback sync messages
    }
  }
}
