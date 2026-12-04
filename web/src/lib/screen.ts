/**
 * ScreenShare: send a browser tab, window or whole screen to the partner.
 *
 * getDisplayMedia() shows the browser's own picker, and the user chooses what
 * to share; a web page can never pick silently. The result is a MediaStream
 * like a webcam's, sent through its own "screen" slot on the WebRTC
 * connection, separate from the movie and the webcam.
 *
 * Audio support varies by browser and OS (see SCREEN_NOTES); if the user
 * shares without audio we say so, because "why can't they hear it?" is the
 * most common screen-share confusion.
 */
import type { PeerMessage } from "./protocol";
import { Store } from "./store";
import { BUFFER_NEAR_MS } from "./buffer";

export type Surface = "browser" | "window" | "monitor";

export interface ScreenSnapshot {
  /** This browser can share its screen at all (not on phones). */
  supported: boolean;
  starting: boolean;
  /** What we're sharing right now. */
  sharing?: MediaStream;
  surface?: Surface;
  /** We're sharing, but no audio track came with it. */
  noAudio: boolean;
  error?: string;
  /** What the partner is sharing with us. */
  partnerScreen?: MediaStream;
}

export interface ScreenShareOptions {
  send(msg: PeerMessage): boolean;
  /** Id of the MediaStream our screen tracks are sent in. */
  streamId: string;
  setOutgoing(stream: MediaStream | null): void;
}


/**
 * Chrome/Edge-only hints; other browsers ignore unknown options.
 * - displaySurface "browser": open the picker on the Tab list, the choice
 *   most likely to include sound.
 * - selfBrowserSurface "exclude": hide this app's own tab, which would show
 *   an endless mirror-in-a-mirror.
 * - systemAudio "include": offer "share system audio" for whole screens
 *   (Windows/ChromeOS).
 * - Audio processing off: it's a movie soundtrack, not a voice. Echo
 *   cancellation or noise suppression would mangle the music.
 */
const DISPLAY_OPTIONS = {
  video: { displaySurface: "browser", frameRate: { ideal: 30, max: 30 }, width: { max: 1920 }, height: { max: 1080 } },
  audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  selfBrowserSurface: "exclude",
  surfaceSwitching: "include",
  systemAudio: "include",
} as DisplayMediaStreamOptions;

export class ScreenShare extends Store<ScreenSnapshot> {
  private partner = { on: false, id: "" };
  private readonly remoteStreams = new Map<string, MediaStream>();
  private readonly remoteReceivers = new Map<string, RTCRtpReceiver[]>();
  /** Same as the movie: hold some of the partner's share in reserve (see buffer.ts). */
  private bufferMs = BUFFER_NEAR_MS;

  constructor(private readonly opts: ScreenShareOptions) {
    super({
      supported: typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function",
      starting: false,
      noAudio: false,
    });
  }

  async start(): Promise<void> {
    if (!this.state.supported || this.state.sharing || this.state.starting) return;
    this.set({ starting: true, error: undefined });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia(DISPLAY_OPTIONS);
    } catch (err) {
      const name = (err as DOMException).name;
      // NotAllowedError is also what you get when the user just closes the
      // picker, so that's not worth an error message.
      this.set({
        starting: false,
        error: name === "NotAllowedError" || name === "AbortError" ? undefined : "Couldn't capture your screen. Please try again.",
      });
      return;
    }
    const video = stream.getVideoTracks()[0];
    // Fires when the user clicks the browser's own "Stop sharing" bar or
    // closes the shared tab.
    video?.addEventListener("ended", () => this.stop());
    this.set({
      starting: false,
      sharing: stream,
      surface: (video?.getSettings() as { displaySurface?: Surface }).displaySurface,
      noAudio: stream.getAudioTracks().length === 0,
    });
    this.opts.setOutgoing(stream);
    this.announce();
  }

  stop(): void {
    const stream = this.state.sharing;
    if (!stream) return;
    stream.getTracks().forEach((t) => t.stop());
    this.set({ sharing: undefined, surface: undefined, noAudio: false });
    this.opts.setOutgoing(null);
    this.announce();
  }

  dismissError(): void {
    this.set({ error: undefined });
  }

  // ------------------------------------------------------------- partner

  onPeerConnected(): void {
    if (this.state.sharing) this.opts.setOutgoing(this.state.sharing);
    this.announce();
  }

  onPeerDisconnected(): void {
    this.partner = { on: false, id: "" };
    this.remoteStreams.clear();
    this.remoteReceivers.clear();
    this.set({ partnerScreen: undefined });
  }

  addRemoteStream(stream: MediaStream, receiver: RTCRtpReceiver): void {
    this.remoteStreams.set(stream.id, stream);
    this.remoteReceivers.set(stream.id, [...(this.remoteReceivers.get(stream.id) ?? []), receiver]);
    this.refreshPartner();
  }

  handle(msg: PeerMessage): void {
    if (msg.t !== "screen") return;
    this.partner = { on: msg.on, id: msg.id };
    this.refreshPartner();
  }

  setStreamBuffer(ms: number): void {
    if (ms === this.bufferMs) return;
    this.bufferMs = ms;
    this.refreshPartner();
  }

  destroy(): void {
    this.state.sharing?.getTracks().forEach((t) => t.stop());
  }

  // ------------------------------------------------------------ internals

  private refreshPartner(): void {
    const stream = this.partner.on ? this.remoteStreams.get(this.partner.id) : undefined;
    for (const r of stream ? (this.remoteReceivers.get(stream.id) ?? []) : []) {
      (r as RTCRtpReceiver & { jitterBufferTarget?: number }).jitterBufferTarget = this.bufferMs;
    }
    if (stream !== this.state.partnerScreen) this.set({ partnerScreen: stream });
  }

  private announce(): void {
    this.opts.send({ t: "screen", on: this.state.sharing !== undefined, id: this.opts.streamId });
  }
}
