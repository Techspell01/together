/**
 * PeerSession wraps one RTCPeerConnection to the partner.
 *
 * How a WebRTC connection comes up, in short:
 *  1. One side creates an "offer": a description (SDP) of what it wants to
 *     send/receive and its encryption fingerprint. The other side replies
 *     with an "answer". Both travel through signaling.
 *  2. Meanwhile each browser gathers ICE candidates (possible network
 *     addresses: local IP, public IP found via STUN, TURN relay) and sends
 *     them over signaling too. ICE tries pairs until one works.
 *  3. Once a path works, DTLS sets up encryption and data/media flow
 *     directly between the two browsers. The server is no longer involved.
 *
 * We use the "perfect negotiation" pattern from the WebRTC spec authors.
 * Either side may start a (re)negotiation at any time, e.g. when a webcam
 * is switched on in Phase 3. If both send offers at the same moment
 * ("glare"), the *polite* peer backs off and accepts the other's offer while
 * the *impolite* peer ignores the incoming one. Each side's role is fixed by
 * comparing peer IDs, so the two always disagree in the right way.
 */
import type { SignalData } from "./signaling";
import { parsePeerMessage, type PeerMessage } from "./protocol";

export type RouteKind = "host" | "srflx" | "prflx" | "relay";

export interface PeerSessionOptions {
  polite: boolean;
  iceServers: RTCIceServer[];
  /** "relay" = only use TURN (testing); default "all". */
  iceTransportPolicy?: RTCIceTransportPolicy;
  sendSignal(data: SignalData): void;
  onMessage(msg: PeerMessage): void;
  onChannelOpen(): void;
  onChannelClose(): void;
  onConnectionState(state: RTCPeerConnectionState): void;
  /** A media track arrived from the partner, grouped in the stream they sent it in. */
  onTrack(stream: MediaStream, receiver: RTCRtpReceiver): void;
  /** A STUN/TURN server refused us (e.g. 401 wrong password, 486 quota). */
  onIceServerError?(code: number, url: string): void;
}

/**
 * Lower ceilings while the connection goes through a TURN relay, for the
 * webcams only: small face tiles look the same at a lower bitrate, and relay
 * data is the one thing that costs free quota. The movie and screen share
 * are deliberately NOT capped: the person watching should see the movie as
 * clearly as the person sharing it, relay or not.
 */
const RELAY_CAPS: Record<string, { video: number; audio: number }> = {
  cam: { video: 300_000, audio: 48_000 },
};

/** How to send one kind of media. Bitrates are upper bounds; WebRTC adapts below them. */
export interface SendProfile {
  videoBitrate: number;
  audioBitrate: number;
  /**
   * How the encoder copes when the network can't carry the full bitrate:
   * "motion" keeps the frame rate and lowers the resolution first; "" (no
   * hint) balances both, which keeps a movie sharper. "speech"/"music" tell
   * the audio pipeline what it is carrying.
   */
  videoHint: string;
  audioHint: string;
}

const MOVIE_AUDIO_BITRATE = 256_000;
/** Up to 8 Mbps: enough for crisp 1080p. WebRTC uses less if the network can't. */
export const MOVIE_PROFILE: SendProfile = {
  videoBitrate: 8_000_000,
  audioBitrate: MOVIE_AUDIO_BITRATE,
  videoHint: "", // balanced: don't sacrifice sharpness first
  audioHint: "music",
};
/** Screen share: usually a video playing in a tab, so treat it like the movie. */
export const SCREEN_PROFILE: SendProfile = {
  videoBitrate: 8_000_000,
  audioBitrate: MOVIE_AUDIO_BITRATE,
  videoHint: "",
  audioHint: "music",
};
export const CAM_PROFILE: SendProfile = {
  videoBitrate: 900_000, // a face tile doesn't need more
  audioBitrate: 64_000,
  videoHint: "motion",
  audioHint: "speech",
};

export interface VideoStats {
  width: number;
  height: number;
  fps: number;
  kbps: number;
  /** Sender only: what's holding quality back ("cpu", "bandwidth", or "none"). */
  limitedBy?: string;
}

/**
 * WebRTC sends Opus audio in mono unless the *receiver* says it can take
 * stereo. We add `stereo=1` to the description we receive, so our own encoder
 * believes the partner asked for stereo. Fine for voice, essential for movies.
 * (Editing a *remote* description like this is a widely used, safe tweak.)
 */
export function preferStereoOpus(sdp: string): string {
  const pt = sdp.match(/a=rtpmap:(\d+) opus\/48000\/2/i)?.[1];
  if (!pt) return sdp;
  return sdp.replace(new RegExp(`a=fmtp:${pt} (.*)`, "g"), (line, params: string) =>
    params.includes("stereo=1") ? line : `a=fmtp:${pt} ${params};stereo=1;sprop-stereo=1;maxaveragebitrate=${MOVIE_AUDIO_BITRATE}`,
  );
}

export class PeerSession {
  readonly pc: RTCPeerConnection;
  /**
   * Network routes ("ICE candidates") found by type, for the Connection
   * details panel. host = this device's own address, srflx = its public
   * address seen via STUN, relay = a TURN relay. If a side only has host
   * candidates, or nobody has relay ones, that usually explains a failure.
   */
  readonly localCandidates: Record<string, number> = {};
  readonly remoteCandidates: Record<string, number> = {};
  /** Last few errors, also for the details panel. */
  readonly errors: string[] = [];
  private readonly channel: RTCDataChannel;
  private makingOffer = false;
  private ignoreOffer = false;
  private closed = false;
  /** Signals are handled strictly one at a time; see handleSignal. */
  private queue: Promise<void> = Promise.resolve();
  /** Our outgoing media slots, keyed "movie:video", "cam:audio", etc. */
  private readonly transceivers = new Map<string, RTCRtpTransceiver>();
  private readonly profiles = new Map<string, SendProfile>();
  /** True while traffic goes through a TURN relay (see setRelayed). */
  private relayed = false;
  /** Previous byte counters, to turn cumulative stats into a bitrate. */
  private readonly lastBytes = new Map<string, { bytes: number; at: number }>();

  constructor(private readonly opts: PeerSessionOptions) {
    const pc = new RTCPeerConnection({
      iceServers: opts.iceServers,
      iceTransportPolicy: opts.iceTransportPolicy ?? "all",
    });
    this.pc = pc;

    // A "negotiated" channel: both sides create it with the same id up front,
    // instead of one side creating it and the other waiting for an
    // `ondatachannel` event. Simpler, and symmetric like the rest of the code.
    this.channel = pc.createDataChannel("together", { negotiated: true, id: 0, ordered: true });
    this.channel.onopen = () => opts.onChannelOpen();
    this.channel.onclose = () => !this.closed && opts.onChannelClose();
    this.channel.onmessage = (ev) => {
      const msg = parsePeerMessage(ev.data);
      if (msg) opts.onMessage(msg);
    };

    // Fires whenever the connection needs a new offer/answer exchange
    // (first data channel now; adding a camera or screen track later).
    pc.onnegotiationneeded = async () => {
      // The *first* handshake is always opened by the impolite side; the
      // polite side waits for that offer and answers it. Perfect negotiation
      // can resolve two simultaneous offers, but on the side that backs down
      // (rolls back its offer) Chrome may then gather no ICE candidates at
      // all, leaving the connection stuck. Simultaneous starts happen on
      // every automatic restart, so we simply avoid them. Later
      // renegotiations (camera, screen share) may still come from either side.
      if (this.opts.polite && !pc.remoteDescription) return;
      try {
        this.makingOffer = true;
        await pc.setLocalDescription(); // no argument = "create the right offer for me"
        opts.sendSignal({ description: pc.localDescription!.toJSON() });
      } catch (err) {
        console.warn("[peer] negotiation failed", err);
        this.noteError(err);
      } finally {
        this.makingOffer = false;
      }
    };

    // Trickle ICE: send each candidate as soon as it is found, rather than
    // waiting for all of them. Connections come up much faster this way.
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) count(this.localCandidates, candidateType(candidate.candidate));
      opts.sendSignal({ candidate: candidate ? candidate.toJSON() : null });
    };

    // A relay or STUN server refusing us (e.g. 401 = wrong TURN password) is
    // otherwise silent: record it for the Connection details panel. Code 701
    // ("host lookup / unreachable") is routine noise, so it's skipped.
    pc.onicecandidateerror = (e) => {
      const ev = e as RTCPeerConnectionIceErrorEvent;
      if (ev.errorCode === 701) return;
      this.noteError(`ICE server ${ev.url}: ${ev.errorCode} ${ev.errorText}`);
      opts.onIceServerError?.(ev.errorCode, ev.url);
    };

    pc.oniceconnectionstatechange = () => {
      // An ICE restart gathers fresh candidates and often recovers a path
      // that broke when, say, someone's Wi-Fi switched networks.
      if (pc.iceConnectionState === "failed") pc.restartIce();
    };
    pc.onconnectionstatechange = () => opts.onConnectionState(pc.connectionState);

    pc.ontrack = (ev) => {
      if (ev.streams[0]) opts.onTrack(ev.streams[0], ev.receiver);
    };
  }

  /**
   * Start, change or stop sending one "slot" of media: the movie, or our webcam.
   *
   * The first time, addTransceiver() adds a video and an audio slot to the
   * connection, which triggers one renegotiation (handled by
   * onnegotiationneeded above). After that, replaceTrack() swaps what flows
   * through those slots, or sends nothing (null), with no renegotiation, so
   * changing the file or turning the camera off is instant.
   *
   * `container` is a stable MediaStream whose id travels with the tracks, so
   * the partner can tell the movie apart from the webcam.
   */
  setOutgoing(slot: string, stream: MediaStream | null, container: MediaStream, profile: SendProfile): void {
    this.profiles.set(slot, profile);
    for (const kind of ["video", "audio"] as const) {
      const track = stream?.getTracks().find((t) => t.kind === kind && t.readyState === "live") ?? null;
      if (track) track.contentHint = kind === "video" ? profile.videoHint : profile.audioHint;
      const key = `${slot}:${kind}`;
      const existing = this.transceivers.get(key);
      if (existing) {
        existing.sender.replaceTrack(track).catch((err) => console.warn("[peer] replaceTrack failed", err));
      } else if (track) {
        const transceiver = this.pc.addTransceiver(track, {
          direction: "sendonly",
          streams: [container],
          sendEncodings: [{ maxBitrate: this.maxBitrate(slot, kind, profile) }],
        });
        this.transceivers.set(key, transceiver);
      }
    }
  }

  /**
   * Switch bitrate ceilings when the route changes between direct and relayed.
   * setParameters() changes an encoder's limits on the fly, with no
   * renegotiation and no interruption.
   */
  setRelayed(relayed: boolean): void {
    if (relayed === this.relayed) return;
    this.relayed = relayed;
    for (const [key, transceiver] of this.transceivers) {
      const [slot, kind] = key.split(":") as [string, "video" | "audio"];
      const profile = this.profiles.get(slot);
      const params = transceiver.sender.getParameters();
      if (!profile || !params.encodings?.length) continue;
      params.encodings[0].maxBitrate = this.maxBitrate(slot, kind, profile);
      transceiver.sender.setParameters(params).catch((err) => this.noteError(err));
    }
  }

  private maxBitrate(slot: string, kind: "video" | "audio", profile: SendProfile): number {
    const cap = RELAY_CAPS[slot];
    if (this.relayed && cap) return cap[kind];
    return kind === "video" ? profile.videoBitrate : profile.audioBitrate;
  }

  /**
   * Feed in a signal from the partner. Handled through a queue because each
   * step is async: if two candidates arrived while we were still applying
   * the offer, running them concurrently would hit the connection in the
   * wrong state.
   */
  handleSignal(data: SignalData): void {
    this.queue = this.queue
      .then(() => this.applySignal(data))
      .catch((err) => {
        console.warn("[peer] signal error", err);
        this.noteError(err);
      });
  }

  send(msg: PeerMessage): boolean {
    if (this.channel.readyState !== "open") return false;
    this.channel.send(JSON.stringify(msg));
    return true;
  }

  /** How the bytes travel right now: directly, or via a TURN relay. */
  async getRoute(): Promise<RouteKind | undefined> {
    const stats = await this.pc.getStats();
    let pairId: string | undefined;
    stats.forEach((s) => {
      if (s.type === "transport" && s.selectedCandidatePairId) pairId = s.selectedCandidatePairId;
    });
    let pair: RTCIceCandidatePairStats | undefined;
    stats.forEach((s) => {
      // Chrome names the pair on the transport; Firefox flags the pair as `selected`.
      if (s.type !== "candidate-pair") return;
      if (s.id === pairId || (!pairId && (s as { selected?: boolean }).selected)) pair = s;
    });
    if (!pair) return undefined;
    const local = stats.get(pair.localCandidateId) as { candidateType?: RouteKind } | undefined;
    return local?.candidateType;
  }

  /** Frames encoded so far for the outgoing movie video, to detect a stalled source. */
  async movieFramesEncoded(): Promise<number | undefined> {
    const sender = this.transceivers.get("movie:video")?.sender;
    if (!sender?.track) return undefined;
    let frames: number | undefined;
    (await sender.getStats()).forEach((s) => {
      if (s.type === "outbound-rtp") frames = (s as RTCOutboundRtpStreamStats).framesEncoded;
    });
    return frames;
  }

  /**
   * Live quality of one video: either what we send in `slot`, or the
   * incoming track with id `trackId`. Bitrate comes from the change in byte
   * counters since the previous call.
   */
  async videoStats(target: { slot: string } | { trackId: string }): Promise<VideoStats | undefined> {
    const sender = "slot" in target ? this.transceivers.get(`${target.slot}:video`)?.sender : undefined;
    if ("slot" in target && !sender?.track) return undefined;
    const report = sender ? await sender.getStats() : await this.pc.getStats();
    let found: VideoStats | undefined;
    report.forEach((s) => {
      const r = s as Record<string, unknown>;
      const outbound = sender && s.type === "outbound-rtp";
      const inbound = !sender && s.type === "inbound-rtp" && "trackId" in target && r.trackIdentifier === target.trackId;
      if (!outbound && !inbound) return;
      const bytes = Number(outbound ? r.bytesSent : r.bytesReceived) || 0;
      const prev = this.lastBytes.get(s.id);
      this.lastBytes.set(s.id, { bytes, at: s.timestamp });
      const kbps = prev && s.timestamp > prev.at ? ((bytes - prev.bytes) * 8) / (s.timestamp - prev.at) : 0;
      found = {
        width: Number(r.frameWidth) || 0,
        height: Number(r.frameHeight) || 0,
        fps: Math.round(Number(r.framesPerSecond) || 0),
        kbps: Math.round(kbps),
        limitedBy: outbound ? String(r.qualityLimitationReason ?? "none") : undefined,
      };
    });
    return found;
  }

  /** A snapshot of this connection for the Connection details panel. */
  async diagnostics(): Promise<Record<string, unknown>> {
    const pc = this.pc;
    const bytes: Record<string, { sent: number; received: number }> = {};
    (await pc.getStats()).forEach((s) => {
      const r = s as Record<string, unknown>;
      if (s.type !== "outbound-rtp" && s.type !== "inbound-rtp") return;
      const kind = String(r.kind ?? "?");
      bytes[kind] ??= { sent: 0, received: 0 };
      if (s.type === "outbound-rtp") bytes[kind].sent += Number(r.bytesSent) || 0;
      else bytes[kind].received += Number(r.bytesReceived) || 0;
    });
    return {
      connection: pc.connectionState,
      ice: pc.iceConnectionState,
      gathering: pc.iceGatheringState,
      signaling: pc.signalingState,
      dataChannel: this.channel.readyState,
      polite: this.opts.polite,
      relayOnly: this.opts.iceTransportPolicy === "relay",
      relayBitrateCaps: this.relayed,
      // The ceiling each outgoing stream really has right now, e.g. "movie:video": 8000000.
      maxBitrates: Object.fromEntries(
        [...this.transceivers].map(([key, t]) => [key, t.sender.getParameters().encodings?.[0]?.maxBitrate ?? null]),
      ),
      localCandidates: this.localCandidates,
      remoteCandidates: this.remoteCandidates,
      route: await this.getRoute(),
      media: pc.getTransceivers().map((t) => `${t.mid ?? "-"}:${t.receiver.track.kind}:${t.currentDirection ?? t.direction}`),
      bytes,
      errors: this.errors,
    };
  }

  private noteError(err: unknown): void {
    this.errors.push(String((err as Error)?.message ?? err).slice(0, 160));
    if (this.errors.length > 5) this.errors.shift();
  }

  close(): void {
    this.closed = true;
    this.channel.close();
    this.pc.close();
  }

  private async applySignal(data: SignalData): Promise<void> {
    if (this.closed) return;
    const pc = this.pc;

    if ("reset" in data) return; // handled by RoomConnection before it gets here
    if ("description" in data) {
      const { type, sdp } = data.description;
      const description: RTCSessionDescriptionInit = { type, sdp: sdp && preferStereoOpus(sdp) };
      // Glare: an offer arrives while we are busy making (or holding) our own.
      const offerCollision =
        description.type === "offer" && (this.makingOffer || pc.signalingState !== "stable");
      this.ignoreOffer = !this.opts.polite && offerCollision;
      if (this.ignoreOffer) return; // impolite: our offer wins, theirs is dropped

      // Polite + collision: setRemoteDescription implicitly rolls back our own
      // pending offer, then accepts theirs.
      await pc.setRemoteDescription(description);
      if (description.type === "offer") {
        await pc.setLocalDescription(); // creates the answer
        this.opts.sendSignal({ description: pc.localDescription!.toJSON() });
      }
    } else {
      try {
        if (data.candidate?.candidate) count(this.remoteCandidates, candidateType(data.candidate.candidate));
        await pc.addIceCandidate(data.candidate ?? undefined);
      } catch (err) {
        // Candidates for an offer we chose to ignore are expected to fail.
        if (!this.ignoreOffer) throw err;
      }
    }
  }
}

function candidateType(candidate: string): string {
  return / typ (\w+)/.exec(candidate)?.[1] ?? "unknown";
}

function count(counter: Record<string, number>, key: string): void {
  counter[key] = (counter[key] ?? 0) + 1;
}
