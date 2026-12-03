/**
 * Signaling: how two browsers exchange the handshake WebRTC needs before
 * they can talk directly. WebRTC deliberately doesn't define this part, so
 * any message channel works. Ours is a WebSocket to a Cloudflare Worker.
 *
 * Everything else in the app talks to the `SignalingClient` interface, so
 * swapping in another transport (PeerJS, Firebase, ...) means writing one
 * new class.
 */

export interface PeerRef {
  /** Stable per browser tab. */
  peerId: string;
  /** New on every page load. */
  epoch: string;
}

/**
 * What WebRTC needs relayed: a session description, or one ICE candidate.
 * `reset` is ours: "I'm starting a fresh connection, drop yours too".
 */
export type SignalData =
  | { description: RTCSessionDescriptionInit }
  | { candidate: RTCIceCandidateInit | null }
  | { reset: true };

/**
 * A signal as sent over the wire. `gen` is the connection attempt it belongs
 * to: it goes up on every automatic restart, so messages from an abandoned
 * attempt (still in flight) can be recognised and dropped.
 */
export type Signal = SignalData & { gen?: number };

export type RoomError = "taken" | "not-found" | "full" | "bad-request" | "unreachable" | "busy";
export type SignalingStatus = "connecting" | "open" | "reconnecting" | "closed";

export interface SignalingHandlers {
  /**
   * We're in. `peers` = whoever was already in the room (0 or 1 people).
   * `iceServers` = TURN relay settings from the server, if it has any.
   */
  onWelcome(peers: PeerRef[], iceServers: RTCIceServer[]): void;
  onPeerJoined(peer: PeerRef): void;
  onPeerLeft(peer: PeerRef): void;
  onSignal(from: PeerRef, data: Signal): void;
  /** Fatal: the client has stopped and will not retry. */
  onError(error: RoomError): void;
  onStatus(status: SignalingStatus): void;
}

export interface SignalingOptions {
  code: string;
  self: PeerRef;
  intent: "create" | "join";
  handlers: SignalingHandlers;
}

export interface SignalingClient {
  send(data: Signal): void;
  close(): void;
}

export type SignalingFactory = (opts: SignalingOptions) => SignalingClient;

type ServerMessage =
  | { type: "welcome"; peers: PeerRef[]; iceServers?: RTCIceServer[] }
  | { type: "peer-joined"; peer: PeerRef }
  | { type: "peer-left"; peer: PeerRef }
  | { type: "signal"; from: PeerRef; data: Signal }
  | { type: "error"; reason: RoomError };

/** Proxies and mobile networks drop silent sockets, so send a tiny ping regularly. */
const KEEPALIVE_MS = 25_000;
const MAX_RETRIES = 6;

function signalingBaseUrl(): string {
  const configured = import.meta.env.VITE_SIGNAL_URL as string | undefined;
  if (configured) return configured.replace(/\/$/, "");
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}`;
}

export class WebSocketSignaling implements SignalingClient {
  private ws: WebSocket | null = null;
  private intent: "create" | "join";
  private welcomed = false;
  private retries = 0;
  private stopped = false;
  private keepalive: ReturnType<typeof setInterval> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Signals produced while the socket is down are sent once we're back. */
  private outbox: string[] = [];

  constructor(private readonly opts: SignalingOptions) {
    this.intent = opts.intent;
    this.open();
  }

  send(data: Signal): void {
    const msg = JSON.stringify({ type: "signal", data });
    if (this.welcomed && this.ws?.readyState === WebSocket.OPEN) this.ws.send(msg);
    else this.outbox.push(msg);
  }

  close(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.keepalive);
    this.ws?.close(1000, "leave");
    this.opts.handlers.onStatus("closed");
  }

  private open(): void {
    const { code, self, handlers } = this.opts;
    handlers.onStatus(this.retries === 0 ? "connecting" : "reconnecting");
    this.welcomed = false;

    const query = new URLSearchParams({ intent: this.intent, peer: self.peerId, epoch: self.epoch });
    const ws = new WebSocket(`${signalingBaseUrl()}/ws/${code}?${query}`);
    this.ws = ws;

    ws.onopen = () => {
      this.keepalive = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send("ping"), KEEPALIVE_MS);
    };

    ws.onmessage = (ev) => {
      if (ev.data === "pong") return;
      let msg: ServerMessage;
      try {
        msg = JSON.parse(ev.data as string) as ServerMessage;
      } catch {
        return;
      }
      switch (msg.type) {
        case "welcome":
          this.welcomed = true;
          this.retries = 0;
          this.intent = "join"; // the room exists now, so any reconnect is a re-join
          handlers.onStatus("open");
          for (const queued of this.outbox.splice(0)) ws.send(queued);
          handlers.onWelcome(msg.peers, Array.isArray(msg.iceServers) ? msg.iceServers : []);
          break;
        case "peer-joined":
          handlers.onPeerJoined(msg.peer);
          break;
        case "peer-left":
          handlers.onPeerLeft(msg.peer);
          break;
        case "signal":
          handlers.onSignal(msg.from, msg.data);
          break;
        case "error":
          this.stopped = true; // the server said no; retrying won't change that
          handlers.onError(msg.reason);
          break;
      }
    };

    ws.onclose = () => {
      clearInterval(this.keepalive);
      if (this.ws !== ws || this.stopped) return;
      if (this.retries >= MAX_RETRIES) {
        this.stopped = true;
        handlers.onError("unreachable");
        handlers.onStatus("closed");
        return;
      }
      // Exponential backoff (1s, 2s, 4s ... capped at 10s) so a server outage
      // isn't hammered by every open tab at once.
      const delay = Math.min(1000 * 2 ** this.retries, 10_000);
      this.retries++;
      handlers.onStatus("reconnecting");
      this.retryTimer = setTimeout(() => this.open(), delay);
    };
  }
}
