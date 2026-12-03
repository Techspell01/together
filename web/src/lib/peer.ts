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
  sendSignal(data: SignalData): void;
  onMessage(msg: PeerMessage): void;
  onChannelOpen(): void;
  onChannelClose(): void;
  onConnectionState(state: RTCPeerConnectionState): void;
  /** A media track arrived from the partner, grouped in the stream they sent it in. */
  onTrack(stream: MediaStream): void;
}

/** Upper bounds for the live movie stream; WebRTC adapts below these to the network. */
const MOVIE_VIDEO_BITRATE = 6_000_000;
const MOVIE_AUDIO_BITRATE = 256_000;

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
  private readonly channel: RTCDataChannel;
  private makingOffer = false;
  private ignoreOffer = false;
  private closed = false;
  /** Signals are handled strictly one at a time; see handleSignal. */
  private queue: Promise<void> = Promise.resolve();
  /** The senders carrying our movie, by track kind ("video" / "audio"). */
  private readonly movieSenders = new Map<string, RTCRtpSender>();

  constructor(private readonly opts: PeerSessionOptions) {
    const pc = new RTCPeerConnection({ iceServers: opts.iceServers });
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
      try {
        this.makingOffer = true;
        await pc.setLocalDescription(); // no argument = "create the right offer for me"
        opts.sendSignal({ description: pc.localDescription!.toJSON() });
      } catch (err) {
        console.warn("[peer] negotiation failed", err);
      } finally {
        this.makingOffer = false;
      }
    };

    // Trickle ICE: send each candidate as soon as it is found, rather than
    // waiting for all of them. Connections come up much faster this way.
    pc.onicecandidate = ({ candidate }) => opts.sendSignal({ candidate: candidate ? candidate.toJSON() : null });

    pc.oniceconnectionstatechange = () => {
      // An ICE restart gathers fresh candidates and often recovers a path
      // that broke when, say, someone's Wi-Fi switched networks.
      if (pc.iceConnectionState === "failed") pc.restartIce();
    };
    pc.onconnectionstatechange = () => opts.onConnectionState(pc.connectionState);

    pc.ontrack = (ev) => {
      if (ev.streams[0]) opts.onTrack(ev.streams[0]);
    };
  }

  /**
   * Start, change or stop sending the movie.
   *
   * The first time, addTransceiver() adds a video and an audio "slot" to the
   * connection, which triggers one renegotiation (handled by
   * onnegotiationneeded above). After that, replaceTrack() swaps what flows
   * through those slots, or sends nothing (null), with no renegotiation, so
   * changing the file or pausing the stream is instant.
   *
   * `container` is a stable MediaStream whose id travels with the tracks, so
   * the partner can tell "the movie" apart from webcams (Phase 3).
   */
  setOutgoingMovie(stream: MediaStream | null, container: MediaStream): void {
    for (const kind of ["video", "audio"] as const) {
      const track = stream?.getTracks().find((t) => t.kind === kind && t.readyState === "live") ?? null;
      // "motion": when bandwidth is short, keep the frame rate smooth and
      // lower the resolution instead (right for film, unlike for slides).
      if (track?.kind === "video") track.contentHint = "motion";
      const sender = this.movieSenders.get(kind);
      if (sender) {
        sender.replaceTrack(track).catch((err) => console.warn("[peer] replaceTrack failed", err));
      } else if (track) {
        const transceiver = this.pc.addTransceiver(track, {
          direction: "sendonly",
          streams: [container],
          sendEncodings: [{ maxBitrate: kind === "video" ? MOVIE_VIDEO_BITRATE : MOVIE_AUDIO_BITRATE }],
        });
        this.movieSenders.set(kind, transceiver.sender);
      }
    }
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
      .catch((err) => console.warn("[peer] signal error", err));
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
    const sender = this.movieSenders.get("video");
    if (!sender?.track) return undefined;
    let frames: number | undefined;
    (await sender.getStats()).forEach((s) => {
      if (s.type === "outbound-rtp") frames = (s as RTCOutboundRtpStreamStats).framesEncoded;
    });
    return frames;
  }

  close(): void {
    this.closed = true;
    this.channel.close();
    this.pc.close();
  }

  private async applySignal(data: SignalData): Promise<void> {
    if (this.closed) return;
    const pc = this.pc;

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
        await pc.addIceCandidate(data.candidate ?? undefined);
      } catch (err) {
        // Candidates for an offer we chose to ignore are expected to fail.
        if (!this.ignoreOffer) throw err;
      }
    }
  }
}
