/**
 * CallEngine: our webcam + mic, and the partner's.
 *
 * Camera and mic are only requested when the user clicks (a permission
 * prompt out of nowhere feels creepy, and browsers block it anyway).
 * Turning the camera or mic off sets `track.enabled = false`: the track keeps
 * flowing but carries black frames / silence, so switching back on is
 * instant with no renegotiation. We also tell the partner via an "av"
 * message, so their UI shows "camera off" instead of a black box.
 */
import type { PeerMessage } from "./protocol";
import { Store } from "./store";

export interface CallSnapshot {
  /** Our camera/mic stream, once permission was granted. */
  local?: MediaStream;
  camOn: boolean;
  micOn: boolean;
  /** Waiting for the browser's permission prompt. */
  requesting: boolean;
  /** Why camera/mic couldn't start, in plain words. */
  error?: string;
  /** Set when we only got part of what we asked for (e.g. mic but no camera). */
  partial?: string;
  partnerStream?: MediaStream;
  partnerCam: boolean;
  partnerMic: boolean;
}

export interface CallEngineOptions {
  send(msg: PeerMessage): boolean;
  /** Id of the MediaStream our webcam tracks are sent in. */
  camStreamId: string;
  /** Start (stream) or stop (null) sending our webcam/mic. */
  setOutgoingCam(stream: MediaStream | null): void;
}

/**
 * Voice processing: echoCancellation removes the partner's voice coming back
 * through our speakers; noiseSuppression removes fans, traffic and typing;
 * autoGainControl evens out loud and quiet speakers. Video: HD (720p), so
 * faces stay sharp even when the webcam strip is shown in fullscreen.
 */
const CONSTRAINTS = {
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 }, facingMode: "user" },
} satisfies MediaStreamConstraints;

export class CallEngine extends Store<CallSnapshot> {
  private partnerId = "";
  private readonly remoteStreams = new Map<string, MediaStream>();

  constructor(private readonly opts: CallEngineOptions) {
    super({ camOn: false, micOn: false, requesting: false, partnerCam: false, partnerMic: false });
  }

  /** Ask for camera + mic. Falls back to whichever one is available. */
  async start(): Promise<void> {
    if (this.state.local || this.state.requesting) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.set({ error: "Camera and mic need a secure (https) page. Open the app from its https link." });
      return;
    }
    this.set({ requesting: true, error: undefined, partial: undefined });
    let stream: MediaStream | undefined;
    let partial: string | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia(CONSTRAINTS);
    } catch (err) {
      const name = (err as DOMException).name;
      if (name === "NotFoundError" || name === "OverconstrainedError" || name === "NotReadableError") {
        // One device missing or busy: try the other on its own.
        stream = await this.tryOnly("audio") ?? (await this.tryOnly("video"));
        if (stream) partial = stream.getVideoTracks().length ? "No microphone found: camera only." : `${explain(name, "camera")} Joined with your mic only.`;
      }
      if (!stream) {
        this.set({ requesting: false, error: explain(name) });
        return;
      }
    }
    // If a device is unplugged or the user revokes permission mid-call.
    for (const track of stream.getTracks()) {
      track.addEventListener("ended", () => this.onTrackEnded(track));
    }
    this.set({
      local: stream,
      requesting: false,
      partial,
      camOn: stream.getVideoTracks().length > 0,
      micOn: stream.getAudioTracks().length > 0,
    });
    this.opts.setOutgoingCam(stream);
    this.announce();
  }

  toggleMic(): void {
    if (!this.state.local) return void this.start();
    const tracks = this.state.local.getAudioTracks();
    if (!tracks.length) return;
    const on = !this.state.micOn;
    tracks.forEach((t) => (t.enabled = on));
    this.set({ micOn: on });
    this.announce();
  }

  toggleCam(): void {
    if (!this.state.local) return void this.start();
    const tracks = this.state.local.getVideoTracks();
    if (!tracks.length) return;
    const on = !this.state.camOn;
    tracks.forEach((t) => (t.enabled = on));
    this.set({ camOn: on });
    this.announce();
  }

  dismissError(): void {
    this.set({ error: undefined, partial: undefined });
  }

  // ------------------------------------------------------------- partner

  onPeerConnected(): void {
    if (this.state.local) this.opts.setOutgoingCam(this.state.local);
    this.announce();
  }

  onPeerDisconnected(): void {
    this.remoteStreams.clear();
    this.partnerId = "";
    this.set({ partnerStream: undefined, partnerCam: false, partnerMic: false });
  }

  addRemoteStream(stream: MediaStream): void {
    this.remoteStreams.set(stream.id, stream);
    this.refreshPartner();
  }

  handle(msg: PeerMessage): void {
    if (msg.t !== "av") return;
    this.partnerId = msg.id;
    this.set({ partnerCam: msg.cam, partnerMic: msg.mic });
    this.refreshPartner();
  }

  destroy(): void {
    this.state.local?.getTracks().forEach((t) => t.stop()); // turns the camera light off
  }

  // ------------------------------------------------------------ internals

  private refreshPartner(): void {
    const stream = this.remoteStreams.get(this.partnerId);
    if (stream !== this.state.partnerStream) this.set({ partnerStream: stream });
  }

  private announce(): void {
    this.opts.send({ t: "av", id: this.opts.camStreamId, cam: this.state.camOn, mic: this.state.micOn });
  }

  private async tryOnly(kind: "audio" | "video"): Promise<MediaStream | undefined> {
    try {
      return await navigator.mediaDevices.getUserMedia({ [kind]: CONSTRAINTS[kind] });
    } catch {
      return undefined;
    }
  }

  private onTrackEnded(track: MediaStreamTrack): void {
    if (track.kind === "video") this.set({ camOn: false, partial: "Your camera stopped (unplugged or blocked)." });
    else this.set({ micOn: false, partial: "Your microphone stopped (unplugged or blocked)." });
    this.announce();
  }
}

/** Turn a getUserMedia error name into something a person can act on. */
function explain(name: string, device = "camera or microphone"): string {
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return `Permission for the ${device} was blocked. Click the camera icon in the address bar, allow access, then try again.`;
    case "NotFoundError":
    case "OverconstrainedError":
      return `No ${device} was found.`;
    case "NotReadableError":
      return `Your ${device} is busy in another app (Zoom, Teams, Camera…). Close it and try again.`;
    default:
      return `Couldn't start your ${device}.`;
  }
}
