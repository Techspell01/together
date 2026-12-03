/**
 * Together: signaling Worker.
 *
 * This is the ONLY server-side code in the app. It never sees video, audio or
 * chat. Its single job is to pass the small WebRTC handshake messages (SDP
 * offers/answers and ICE candidates, a few KB in total) between the two people
 * in a room until their browsers can talk to each other directly.
 *
 * Every room code maps to one Durable Object instance (`Room` below).
 * Cloudflare guarantees there is exactly one instance per name worldwide, so
 * it is a natural, race-free place to enforce "max 2 people per room".
 */
import { DurableObject } from "cloudflare:workers";
import { isAllowedOrigin, RateLimiter } from "./guard";
import { getIceServers, type IceServer, type TurnEnv } from "./turn";

export interface Env extends TurnEnv {
  ROOMS: DurableObjectNamespace<Room>;
  /** Comma-separated origins allowed to use this Worker, e.g. "https://together.pages.dev". */
  ALLOWED_ORIGINS?: string;
}

/** Room joins per IP per minute: plenty for people, slow for code-guessing scripts. */
const joinLimiter = new RateLimiter(30, 60_000);

/** Must match web/src/lib/roomCode.ts. 31 symbols: no 0/O or 1/I/L look-alikes. */
const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_PEERS = 2;
/** A room nobody has connected to for this long is forgotten, freeing its code. */
const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
/** Real SDP offers are a few KB; anything much bigger is not a legitimate signal. */
const MAX_MESSAGE_CHARS = 64 * 1024;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");

    const match = url.pathname.match(/^\/ws\/([A-Z0-9]{6})$/);
    if (!match || !CODE_RE.test(match[1])) {
      return new Response("Not found", { status: 404 });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    if (!isAllowedOrigin(request.headers.get("Origin"), env.ALLOWED_ORIGINS)) {
      return new Response("Forbidden", { status: 403 });
    }
    // Cloudflare sets the visitor's IP. Locally (wrangler dev) it's absent or
    // loopback, and the test suite opens many rooms quickly, so don't limit it.
    const ip = request.headers.get("CF-Connecting-IP");
    if (ip && !isLoopback(ip) && !joinLimiter.allow(ip)) return rejectSocket("busy");

    // idFromName is deterministic: every request for code "K7Q2MX", from
    // anywhere in the world, reaches the same Room instance.
    const room = env.ROOMS.get(env.ROOMS.idFromName(match[1]));
    return room.fetch(request);
  },
} satisfies ExportedHandler<Env>;

function isLoopback(ip: string): boolean {
  return ip === "::1" || ip.startsWith("127.");
}

/**
 * Accept a WebSocket only to tell the client why it can't stay: browsers hide
 * the HTTP status of a failed upgrade from JavaScript, so a message is the only
 * way to show a useful error.
 */
function rejectSocket(reason: string): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.send(JSON.stringify({ type: "error", reason }));
  server.close(4000, reason);
  return new Response(null, { status: 101, webSocket: client });
}

/** Who owns a socket. Stored on the socket so it survives hibernation. */
interface PeerRef {
  /** Stable per browser tab (sessionStorage): survives refresh. Owns the "seat". */
  peerId: string;
  /** New on every page load: lets the partner tell "refreshed" from "blipped". */
  epoch: string;
}

export class Room extends DurableObject<Env> {
  /** TURN credentials for this room, reused for 12h (they're valid for 24h). */
  private ice: { servers: IceServer[]; until: number } | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answer the client's keep-alive "ping" without waking the object from
    // hibernation, so an idle room costs (almost) nothing on the free plan.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams;
    const intent = params.get("intent");
    const self: PeerRef = { peerId: params.get("peer") ?? "", epoch: params.get("epoch") ?? "" };

    if ((intent !== "create" && intent !== "join") || !ID_RE.test(self.peerId) || !ID_RE.test(self.epoch)) {
      return rejectSocket("bad-request");
    }

    // Fetch TURN credentials *before* the seat checks below. This is a network
    // call, and while it's in flight Cloudflare may deliver another join to
    // this room; doing it later would let two simultaneous joins both pass the
    // 2-person check. (Storage calls, by contrast, hold other events back.)
    const iceServers = await this.iceServers();

    const exists = (await this.ctx.storage.get<number>("createdAt")) !== undefined;
    if (intent === "create" && exists) return rejectSocket("taken"); // code collision: client picks another
    if (intent === "join" && !exists) return rejectSocket("not-found");

    // If this same tab is already connected (it refreshed, or its network
    // blipped), that old socket is stale. Close it so it doesn't hold a seat.
    const others: WebSocket[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (peerOf(ws)?.peerId === self.peerId) closeQuietly(ws, 4001, "replaced");
      else others.push(ws);
    }
    if (others.length >= MAX_PEERS) return rejectSocket("full");

    if (!exists) await this.ctx.storage.put("createdAt", Date.now());
    await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);

    const { 0: client, 1: server } = new WebSocketPair();

    // acceptWebSocket (rather than server.accept()) is the Hibernation API:
    // the object can be evicted from memory between messages while the
    // sockets stay open, which is what keeps this inside the free tier.
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(self);

    const present = others.map(peerOf).filter((p): p is PeerRef => p !== null);
    // TURN credentials travel only to people who actually got into a room.
    server.send(JSON.stringify({ type: "welcome", peers: present, iceServers }));
    for (const ws of others) sendQuietly(ws, JSON.stringify({ type: "peer-joined", peer: self }));

    return new Response(null, { status: 101, webSocket: client });
  }

  /** Relay a signal to the other person in the room, stamped with who sent it. */
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string" || message.length > MAX_MESSAGE_CHARS) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (!isSignal(parsed)) return;

    const from = peerOf(ws);
    if (!from) return;
    const out = JSON.stringify({ type: "signal", from, data: parsed.data });
    for (const other of this.ctx.getWebSockets()) {
      if (peerOf(other)?.peerId !== from.peerId) sendQuietly(other, out);
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    closeQuietly(ws, 1000, "bye");
    this.announceLeave(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.announceLeave(ws);
  }

  /** Fires ROOM_TTL_MS after the last connection: forget the room unless it is in use. */
  async alarm(): Promise<void> {
    if (this.ctx.getWebSockets().length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);
      return;
    }
    await this.ctx.storage.deleteAll();
  }

  private async iceServers(): Promise<IceServer[]> {
    if (this.ice && Date.now() < this.ice.until) return this.ice.servers;
    const servers = await getIceServers(this.env);
    this.ice = { servers, until: Date.now() + 12 * 60 * 60 * 1000 };
    return servers;
  }

  private announceLeave(ws: WebSocket): void {
    const gone = peerOf(ws);
    if (!gone) return;
    const remaining = this.ctx.getWebSockets().filter((o) => o !== ws);
    // A stale socket closing after its tab already reconnected is not a "leave".
    if (remaining.some((o) => peerOf(o)?.peerId === gone.peerId)) return;
    const msg = JSON.stringify({ type: "peer-left", peer: gone });
    for (const o of remaining) sendQuietly(o, msg);
  }
}

function peerOf(ws: WebSocket): PeerRef | null {
  return (ws.deserializeAttachment() as PeerRef | null) ?? null;
}

function isSignal(v: unknown): v is { type: "signal"; data: object } {
  return (
    typeof v === "object" && v !== null &&
    (v as { type?: unknown }).type === "signal" &&
    typeof (v as { data?: unknown }).data === "object" &&
    (v as { data?: unknown }).data !== null
  );
}

function sendQuietly(ws: WebSocket, msg: string): void {
  try {
    ws.send(msg);
  } catch {
    /* socket already closing; its close handler will clean up */
  }
}

function closeQuietly(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    /* already closed */
  }
}
