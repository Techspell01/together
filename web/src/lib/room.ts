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
 */
import { randomId, rememberRoom, tabPeerId } from "./ids";
import { getIceServers } from "./iceServers";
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
}

const PING_INTERVAL_MS = 2000;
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
    this.snapshot = { code, status: "connecting", signaling: "connecting", partnerLeft: false, nudges: 0 };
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

  leave(): void {
    this.left = true;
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
        onWelcome: (peers) => {
          rememberRoom(this.snapshot.code);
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
          if (from.peerId === this.remote?.peerId && from.epoch === this.remote.epoch) {
            this.session?.handleSignal(data);
          }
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
    // connection is gone, so start a clean one.
    this.endSession();
    this.remote = peer;
    this.set({ status: "linking", partnerLeft: false, rttMs: undefined, route: undefined });

    const session = new PeerSession({
      // Deterministic and opposite on the two sides: exactly one is polite.
      polite: this.self.peerId < peer.peerId,
      iceServers: getIceServers(),
      sendSignal: (data) => this.signaling?.send(data),
      onMessage: (msg) => this.onPeerMessage(msg),
      onTrack: (stream, receiver) => {
        this.sync.addRemoteStream(stream, receiver);
        this.call.addRemoteStream(stream);
        this.screen.addRemoteStream(stream, receiver);
      },
      onChannelOpen: () => {
        this.set({ status: "connected" });
        this.startTimers();
        this.sync.onPeerConnected();
        this.call.onPeerConnected();
        this.screen.onPeerConnected();
      },
      onChannelClose: () => {
        if (this.session !== session) return;
        this.set({ status: "linking" });
        this.sync.onPeerDisconnected();
      },
      onConnectionState: (state) => {
        if (this.session !== session) return;
        if (state === "failed") this.set({ status: "failed" });
        else if (state === "connected" && this.snapshot.status === "failed") this.set({ status: "connected" });
      },
    });
    this.session = session;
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
      if (r && r !== this.snapshot.route) this.set({ route: r });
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
        // Exponential moving average: one slow ping shouldn't jerk the sync.
        this.rttSmoothMs = this.rttSmoothMs === undefined ? sample : 0.8 * this.rttSmoothMs + 0.2 * sample;
        this.set({ rttMs: Math.round(this.rttSmoothMs) });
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
