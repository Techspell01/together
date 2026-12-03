import { useEffect, useRef, useState, type DragEvent } from "react";
import type { CallEngine } from "../lib/call";
import { formatTime } from "../lib/format";
import { useStore } from "../lib/store";
import { subtitleFileToUrl } from "../lib/subtitles";
import type { ScreenShare } from "../lib/screen";
import type { SyncEngine } from "../lib/sync";
import { CamStrip } from "./CamStrip";
import { CamIcon, FullscreenIcon, HeartIcon, MicIcon, MonitorIcon, PauseIcon, PeopleIcon, PlayIcon, VolumeIcon } from "./icons";

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const VIDEO_ACCEPT = "video/*,.mkv,.mp4,.webm,.mov,.m4v";
const IDLE_MS = 3000;
const TIP_KEY = "together:headphones-tip";

/** Partner is in the room but the direct connection isn't up (yet). */
export interface LinkInfo {
  failed: boolean;
  attempt: number;
  help: string;
  onRetry(): void;
  /** Offer "Add your own relay" (when a relay is what's missing or failing). */
  onAddRelay?(): void;
}

/** Hearts received from / sent to the partner, and how to send one. */
export interface Hearts {
  received: number;
  sent: number;
  send(): void;
}

const HEART_MS = 2600;

interface Props {
  engine: SyncEngine;
  call: CallEngine;
  screen: ScreenShare;
  link?: LinkInfo;
  hearts: Hearts;
  /** The connection currently goes through a TURN relay. */
  relayed: boolean;
}

const SURFACE_NAME = { browser: "a browser tab", window: "a window", monitor: "your whole screen" } as const;

/** Plain-language limits of screen sharing, shown before and during a share. */
function ScreenNotes() {
  return (
    <ul className="screen-notes">
      <li>
        For sound, pick a <b>Chrome/Edge tab</b> and tick <b>"Share tab audio"</b>. Whole-screen audio works only in
        Chrome/Edge on Windows; on a Mac only tab audio can be shared.
      </li>
      <li>Netflix, Prime Video, Disney+ and similar sites usually show black when shared. That's their copy protection.</li>
    </ul>
  );
}

/** A <video> showing a live MediaStream (partner's screen, or our own preview). */
function StreamVideo({ stream, muted, volume, testId }: { stream: MediaStream; muted?: boolean; volume: number; testId: string }) {
  const [el, setEl] = useState<HTMLVideoElement | null>(null);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    if (!el) return;
    el.srcObject = stream;
    el.play()
      .then(() => setBlocked(false))
      .catch((err: DOMException) => err.name === "NotAllowedError" && setBlocked(true));
  }, [el, stream]);
  useEffect(() => {
    if (el) el.volume = volume;
  }, [el, volume]);
  return (
    <>
      <video ref={setEl} data-testid={testId} autoPlay playsInline muted={muted} />
      {blocked && (
        <button className="gesture" onClick={() => void el?.play().then(() => setBlocked(false))}>
          ▶ Click to watch
        </button>
      )}
    </>
  );
}

/** Mirror the bits of <video> state the controls display. */
function useMediaState(video: HTMLVideoElement | null) {
  const [m, setM] = useState({ time: 0, duration: 0, paused: true });
  useEffect(() => {
    if (!video) return;
    const update = () =>
      setM({ time: video.currentTime, duration: Number.isFinite(video.duration) ? video.duration : 0, paused: video.paused });
    const events = ["timeupdate", "play", "pause", "seeked", "durationchange", "loadedmetadata"];
    for (const e of events) video.addEventListener(e, update);
    update();
    return () => events.forEach((e) => video.removeEventListener(e, update));
  }, [video]);
  return m;
}

/** Re-render a few times a second while `active` (for the viewer's clock). */
function useTicker(active: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(id);
  }, [active]);
}

/**
 * Cinema mode. We fullscreen the whole stage <div> (video + webcams +
 * controls), not the <video> itself: a fullscreened <video> shows only the
 * browser's own controls and hides everything else on the page.
 * iPhone Safari can't fullscreen a <div>, so there we fake it with CSS.
 */
function useFullscreen(stage: HTMLElement | null) {
  const [real, setReal] = useState(false);
  const [fake, setFake] = useState(false);

  useEffect(() => {
    const onChange = () => setReal(document.fullscreenElement !== null && document.fullscreenElement === stage);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [stage]);

  useEffect(() => {
    if (!fake) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setFake(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fake]);

  const toggle = async () => {
    if (document.fullscreenElement) return void document.exitFullscreen();
    if (fake) return setFake(false);
    if (stage && document.fullscreenEnabled) {
      try {
        await stage.requestFullscreen({ navigationUI: "hide" });
        // Phones: turn sideways for the movie. Unsupported on most desktops; ignore.
        const orientation = screen.orientation as ScreenOrientation & { lock?(o: string): Promise<void> };
        orientation.lock?.("landscape").catch(() => {});
        return;
      } catch {
        /* fall through to the CSS version */
      }
    }
    setFake(true);
  };

  return { active: real || fake, fake, toggle };
}

/** True after `ms` without mouse/keyboard activity, while `enabled`. */
function useIdle(target: HTMLElement | null, enabled: boolean, ms: number): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!target || !enabled) {
      setIdle(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => setIdle(true), ms);
    };
    wake();
    target.addEventListener("pointermove", wake);
    target.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    return () => {
      clearTimeout(timer);
      target.removeEventListener("pointermove", wake);
      target.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
    };
  }, [target, enabled, ms]);
  return idle;
}

function readTipDismissed(): boolean {
  try {
    return localStorage.getItem(TIP_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Floating hearts, drawn inside the stage so they also show in fullscreen.
 * They rise along the right edge, away from the middle of the movie, and
 * can't be clicked (pointer-events: none), so they never get in the way.
 */
function useFloatingHearts(received: number, sent: number) {
  const [hearts, setHearts] = useState<{ id: number; mine: boolean; x: number }[]>([]);
  const nextId = useRef(0);
  const spawn = (mine: boolean) => {
    const id = ++nextId.current;
    const x = Math.round(Math.random() * 46); // a little sideways scatter
    setHearts((h) => [...h, { id, mine, x }]);
    setTimeout(() => setHearts((h) => h.filter((heart) => heart.id !== id)), HEART_MS);
  };
  const seen = useRef({ received, sent });
  useEffect(() => {
    if (received > seen.current.received) spawn(false);
    if (sent > seen.current.sent) spawn(true);
    seen.current = { received, sent };
  }, [received, sent]);
  return hearts;
}

export function Player({ engine, call, screen, link, hearts, relayed }: Props) {
  const sync = useStore(engine);
  const av = useStore(call);
  const sc = useStore(screen);
  const [file, setFile] = useState<File | null>(null);
  const [src, setSrc] = useState<string>();
  const [subs, setSubs] = useState<string>();
  const [subsOn, setSubsOn] = useState(true);
  const [error, setError] = useState<string>();
  const [scrub, setScrub] = useState<number | null>(null);
  const [volume, setVolume] = useState(1);
  const [showCams, setShowCams] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [tipDismissed, setTipDismissed] = useState(readTipDismissed);
  // Callback refs (via useState) so effects re-run when the element mounts.
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [remoteVideo, setRemoteVideo] = useState<HTMLVideoElement | null>(null);
  const [remoteBlocked, setRemoteBlocked] = useState(false);
  const seekRef = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const subsInput = useRef<HTMLInputElement>(null);
  const m = useMediaState(video);
  const floatingHearts = useFloatingHearts(hearts.received, hearts.sent);
  const fullscreen = useFullscreen(stage);

  /** Watching the partner's live stream instead of our own file. */
  const viewing = !src && sync.partnerMovie !== undefined;
  /** A screen share (theirs, or ours) covers the movie while it's on. */
  const screenShown = sc.partnerScreen !== undefined || sc.sharing !== undefined;
  const hasMovie = (Boolean(src) || viewing) && !screenShown;
  useTicker(viewing && sync.mirror?.s.paused === false);

  // What the controls show: our own <video>, or (viewing) the host's reported state.
  const view = viewing
    ? { time: engine.position(), duration: sync.partner?.duration ?? 0, paused: sync.mirror?.s.paused ?? true }
    : m;

  // Hide controls and cursor while the movie plays and nobody touches anything.
  const idle = useIdle(stage, (hasMovie && !view.paused) || sc.partnerScreen !== undefined, IDLE_MS);
  const stripVisible = showCams && (av.local !== undefined || sync.partnerConnected);

  // A blob: URL lets the <video> read the file straight from disk. Nothing is uploaded.
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setSrc(url);
    setError(undefined);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => () => void (subs && URL.revokeObjectURL(subs)), [subs]);

  useEffect(() => {
    engine.attach(video);
    return () => engine.attach(null);
  }, [engine, video]);

  // Show the partner's live movie. srcObject (not src) is how a <video>
  // plays a MediaStream instead of a file.
  useEffect(() => {
    if (!remoteVideo || !sync.partnerMovie) return;
    remoteVideo.srcObject = sync.partnerMovie;
    remoteVideo
      .play()
      .then(() => setRemoteBlocked(false))
      .catch((err: DOMException) => err.name === "NotAllowedError" && setRemoteBlocked(true));
  }, [remoteVideo, sync.partnerMovie]);

  useEffect(() => {
    if (video) video.volume = volume;
    if (remoteVideo) remoteVideo.volume = volume;
  }, [video, remoteVideo, volume]);

  // Subtitles: on/off, and lifted above the webcam strip so faces don't cover them.
  useEffect(() => {
    const track = video?.textTracks[0];
    if (!track) return;
    track.mode = subsOn ? "showing" : "hidden";
    const place = () => {
      for (const cue of Array.from(track.activeCues ?? [])) {
        // Negative line numbers count up from the bottom of the video.
        (cue as VTTCue).line = stripVisible ? -6 : "auto";
      }
    };
    place();
    track.addEventListener("cuechange", place);
    return () => track.removeEventListener("cuechange", place);
  }, [video, subs, subsOn, stripVisible]);

  // Commit a seek when the slider is released (the native `change` event),
  // not on every pixel of dragging, which would flood the partner with seeks.
  useEffect(() => {
    const el = seekRef.current;
    if (!el) return;
    const commit = () => {
      engine.seek(Number(el.value));
      setScrub(null);
    };
    el.addEventListener("change", commit);
    return () => el.removeEventListener("change", commit);
  }, [engine, src, viewing]);

  // Keyboard shortcuts, unless the user is typing or focused on a control.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      // Typing somewhere (room code, relay settings, seek slider): not a shortcut.
      if (target.closest("input, select, textarea, [contenteditable]")) return;
      // A focused button already reacts to Space/Enter itself; letting those
      // through too would trigger twice. Letter shortcuts are fine.
      if (target.closest("button") && (e.key === " " || e.key === "Enter")) return;
      const key = e.key.toLowerCase();
      if (key === "f") void fullscreen.toggle();
      else if (key === "m") call.toggleMic();
      else if (key === "h") hearts.send();
      else if (!hasMovie) return;
      else if (key === " " || key === "k") engine.toggle();
      else if (key === "arrowleft") engine.seekBy(-5);
      else if (key === "arrowright") engine.seekBy(5);
      else if (key === "j") engine.seekBy(-10);
      else if (key === "l") engine.seekBy(10);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine, call, hasMovie, fullscreen, hearts]);

  const pickFile = (f: File | undefined) => f && setFile(f);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    pickFile(e.dataTransfer.files[0]);
  };
  const loadSubs = async (f: File | undefined) => {
    if (!f) return;
    setSubs(await subtitleFileToUrl(f));
    setSubsOn(true);
  };
  const startShare = () => {
    // Sharing takes over the stage, so don't leave the movie running underneath.
    if (src && video && !video.paused) engine.pause();
    void screen.start();
  };
  const dismissTip = () => {
    setTipDismissed(true);
    try {
      localStorage.setItem(TIP_KEY, "1");
    } catch {
      /* private mode: tip just comes back next time */
    }
  };

  let partnerLine: string | null = null;
  if (sc.partnerScreen) partnerLine = "Your partner is sharing their screen.";
  else if (sc.sharing) partnerLine = `You're sharing ${sc.surface ? SURFACE_NAME[sc.surface] : "your screen"}.`;
  else if (viewing) partnerLine = `Watching "${sync.partner?.name ?? "your partner's movie"}" live from your partner.`;
  else if (sync.streamingOut) partnerLine = "Your partner is watching your movie live.";
  else if (sync.partnerConnected && sync.partner) {
    partnerLine = `Partner's file: ${sync.partner.name} (${formatTime(sync.partner.duration)})`;
  }

  const stageClass = [
    "stage",
    fullscreen.active && "cinema",
    fullscreen.fake && "fake-fullscreen",
    // Nothing playing yet: the stage shows paper, so controls switch to ink.
    !hasMovie && !screenShown && "empty",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section className="player">
      <input
        ref={fileInput}
        type="file"
        accept={VIDEO_ACCEPT}
        hidden
        data-testid="file-input"
        onChange={(e) => pickFile(e.target.files?.[0])}
      />
      <input
        ref={subsInput}
        type="file"
        accept=".srt,.vtt"
        hidden
        data-testid="subs-input"
        onChange={(e) => void loadSubs(e.target.files?.[0])}
      />

      {sync.mismatchS !== undefined && sync.local && sync.partner && (
        <p className="banner banner-warn" data-testid="mismatch">
          Heads up: your files differ in length by {Math.round(sync.mismatchS)}s (yours {formatTime(sync.local.duration)},
          partner's {formatTime(sync.partner.duration)}). They're probably different versions, so scenes may not line up.
        </p>
      )}

      <div
        ref={setStage}
        className={stageClass}
        data-testid="stage"
        data-idle={idle}
        onDragOver={(e) => {
          e.preventDefault();
          if (!dragging) setDragging(true);
        }}
        onDragLeave={(e) => {
          // Only when leaving the stage itself, not when moving between its children.
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={onDrop}
      >
        {src ? (
          // Distinct `key`s: without them React would reuse the same <video>
          // element when switching between the stream and our own file, and
          // a leftover srcObject (live stream) silently overrides src.
          <video
            key="local"
            ref={setVideo}
            data-testid="local-video"
            src={src}
            playsInline
            onClick={() => engine.toggle()}
            onLoadedMetadata={(e) =>
              file && engine.fileLoaded({ name: file.name, size: file.size, duration: e.currentTarget.duration })
            }
            onError={() =>
              setError(
                "Your browser can't play this file's format. MP4 (H.264 + AAC) and WebM work everywhere; MKV works in Chrome/Edge only if its codecs are supported.",
              )
            }
          >
            {subs && <track key={subs} kind="subtitles" src={subs} srcLang="und" label="Subtitles" default />}
          </video>
        ) : viewing ? (
          <video key="remote" ref={setRemoteVideo} data-testid="remote-video" playsInline autoPlay onClick={() => engine.toggle()} />
        ) : (
          <div className={`dropzone ${dragging ? "dragging" : ""}`}>
            {sync.partner && sync.partnerConnected ? (
              <p className="dropzone-title">Connecting to your partner's movie…</p>
            ) : (
              <>
                <p className="dropzone-title">{dragging ? "Drop it!" : "Pick a movie to watch together"}</p>
                <p className="hint">
                  Your partner sees it live, and either of you can pause, play or skip. It goes straight from your
                  computer to theirs, never through a server.
                </p>
                <button className="btn btn-primary" onClick={() => fileInput.current?.click()}>
                  Choose video file
                </button>
                <p className="hint">or drop it here</p>
                {sc.supported && (
                  <div className="share-alt">
                    <p className="hint">
                      Watching on YouTube or another site?{" "}
                      <button className="link" onClick={startShare}>
                        Share a browser tab instead
                      </button>
                    </p>
                    <ScreenNotes />
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {sc.partnerScreen ? (
          <div className="screen-layer">
            <StreamVideo stream={sc.partnerScreen} volume={volume} testId="screen-video" />
          </div>
        ) : (
          sc.sharing && (
            <div className="screen-layer">
              {/* Muted: the shared tab is already playing its sound on this computer. */}
              <StreamVideo stream={sc.sharing} muted volume={0} testId="screen-preview" />
              <p className="screen-caption">Your partner sees this live</p>
            </div>
          )
        )}

        {!screenShown && (sync.needsGesture || (viewing && remoteBlocked)) && (
          <button
            className="gesture"
            onClick={() => {
              if (viewing) void remoteVideo?.play().then(() => setRemoteBlocked(false));
              else engine.resumeAfterGesture();
            }}
          >
            ▶ Your partner pressed play. Click to start.
          </button>
        )}
        {sync.notice?.text && (
          <div key={sync.notice.id} className="toast" role="status">
            {sync.notice.text}
          </div>
        )}

        {stripVisible && <CamStrip call={call} partnerPresent={sync.partnerConnected} />}

        <div className="hearts" aria-hidden>
          {floatingHearts.map((h) => (
            <span
              key={h.id}
              className={`heart-float ${h.mine ? "mine" : ""}`}
              style={{ "--x": `${h.x}px` } as React.CSSProperties}
              data-testid={h.mine ? "heart-sent" : "nudge"}
            >
              <HeartIcon size={h.mine ? 34 : 48} filled={!h.mine} />
            </span>
          ))}
        </div>

        {/* Make "not connected yet" impossible to miss: anything you play now
            can't reach your partner until this goes away. */}
        {link && (
          <div className={`link-note ${link.failed ? "link-failed" : ""}`} aria-live="polite" data-testid="link-note">
            {link.failed ? (
              <>
                <p className="link-title">Can't reach your partner's device</p>
                <p className="link-help">{link.help}</p>
                <div className="link-actions">
                  <button className="btn btn-primary btn-sm" onClick={link.onRetry}>
                    Try again
                  </button>
                  {link.onAddRelay && (
                    <button className="btn btn-sm" onClick={link.onAddRelay}>
                      Add your own relay
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <p className="link-title">
                  <span className="link-spinner" aria-hidden />
                  {link.attempt > 1 ? `Still connecting… (attempt ${link.attempt})` : "Connecting to your partner…"}
                </p>
                <p className="link-help">Your movie and cameras will show on their screen once you're connected.</p>
                <button className="link" onClick={link.onRetry}>
                  Taking long? Try again
                </button>
              </>
            )}
          </div>
        )}

        <div className="controls">
          {sc.partnerScreen && (
            <label className="movie-volume" title="Volume">
              <VolumeIcon />
              <input
                className="volume"
                type="range"
                aria-label="Movie volume"
                min={0}
                max={1}
                step={0.05}
                value={volume}
                onChange={(e) => setVolume(Number(e.target.value))}
              />
            </label>
          )}
          {hasMovie && (
            <>
              <button
                className="ctl"
                aria-label={view.paused ? "Play" : "Pause"}
                onClick={() => (view.paused ? engine.play() : engine.pause())}
              >
                {view.paused ? <PlayIcon /> : <PauseIcon />}
              </button>
              <span className="time">{formatTime(scrub ?? view.time)}</span>
              <input
                ref={seekRef}
                className="seek"
                type="range"
                aria-label="Seek"
                min={0}
                max={view.duration || 0}
                step={0.1}
                value={scrub ?? Math.min(view.time, view.duration || 0)}
                onChange={(e) => setScrub(Number(e.target.value))}
              />
              <span className="time time-total">{formatTime(view.duration)}</span>
              <select
                className="ctl-select"
                aria-label="Playback speed"
                value={sync.rate}
                onChange={(e) => engine.setRate(Number(e.target.value))}
              >
                {SPEEDS.map((r) => (
                  <option key={r} value={r}>
                    {r}×
                  </option>
                ))}
              </select>
              {/* Turn the movie down while you talk; your partner's voice has its own slider. */}
              <label className="movie-volume" title="Movie volume">
                <VolumeIcon />
                <input
                  className="volume"
                  type="range"
                  aria-label="Movie volume"
                  min={0}
                  max={1}
                  step={0.05}
                  value={volume}
                  onChange={(e) => setVolume(Number(e.target.value))}
                />
              </label>
              {/* Subtitles are drawn on top of the local <video> and aren't part of
                  the captured stream, so in stream mode only the host has them. */}
              {!viewing &&
                (subs ? (
                  <button className="ctl ctl-text" aria-pressed={subsOn} onClick={() => setSubsOn(!subsOn)}>
                    CC {subsOn ? "on" : "off"}
                  </button>
                ) : (
                  <button className="ctl ctl-text" onClick={() => subsInput.current?.click()}>
                    + Subtitles
                  </button>
                ))}
            </>
          )}
          <span className="controls-spacer" />
          <button
            className="ctl"
            aria-label="Send heart"
            title="Send a heart (H)"
            onClick={hearts.send}
            disabled={!sync.partnerConnected}
          >
            <HeartIcon />
          </button>
          {sc.supported && (
            <button
              className={`ctl ${sc.sharing ? "ctl-live" : ""}`}
              aria-label={sc.sharing ? "Stop sharing" : "Share screen"}
              title={sc.sharing ? "Stop sharing" : "Share a tab, window or screen"}
              onClick={() => (sc.sharing ? screen.stop() : startShare())}
              disabled={sc.starting}
            >
              <MonitorIcon off={Boolean(sc.sharing)} />
            </button>
          )}
          <button
            className={`ctl ${av.local && !av.micOn ? "ctl-off" : ""}`}
            aria-label={av.local ? (av.micOn ? "Mute mic" : "Unmute mic") : "Turn on mic"}
            title="Mic (M)"
            onClick={() => call.toggleMic()}
          >
            <MicIcon off={!av.micOn} />
          </button>
          <button
            className={`ctl ${av.local && !av.camOn ? "ctl-off" : ""}`}
            aria-label={av.local ? (av.camOn ? "Turn camera off" : "Turn camera on") : "Turn on camera"}
            title="Camera"
            onClick={() => call.toggleCam()}
          >
            <CamIcon off={!av.camOn} />
          </button>
          <button
            className="ctl"
            aria-label={showCams ? "Hide webcams" : "Show webcams"}
            title={showCams ? "Hide webcams" : "Show webcams"}
            onClick={() => setShowCams(!showCams)}
          >
            <PeopleIcon off={!showCams} />
          </button>
          <button
            className="ctl"
            aria-label={fullscreen.active ? "Exit fullscreen" : "Enter fullscreen"}
            title="Fullscreen (F)"
            onClick={() => void fullscreen.toggle()}
          >
            <FullscreenIcon exit={fullscreen.active} />
          </button>
        </div>
      </div>

      {error && <p className="banner banner-bad">{error}</p>}
      {av.error && (
        <p className="banner banner-bad" data-testid="call-error">
          {av.error}{" "}
          <button className="btn btn-ghost btn-sm" onClick={() => call.dismissError()}>
            OK
          </button>
        </p>
      )}
      {av.partial && <p className="banner banner-warn">{av.partial}</p>}
      {relayed && viewing && (
        <p className="banner banner-tip" data-testid="relay-tip">
          You're connected through a relay (your networks block direct connections), so the movie comes in at a
          lower quality to save data. Have the same file? Click <b>I have this file too</b> for full quality.
        </p>
      )}
      {relayed && sync.streamingOut && (
        <p className="banner banner-tip" data-testid="relay-tip">
          Connected through a relay, so your movie is sent at a lower quality to save data. For full quality, your
          partner can play their own copy ("I have this file too").
        </p>
      )}
      {sc.error && (
        <p className="banner banner-bad">
          {sc.error}{" "}
          <button className="btn btn-ghost btn-sm" onClick={() => screen.dismissError()}>
            OK
          </button>
        </p>
      )}
      {sc.sharing && sc.noAudio && (
        <div className="banner banner-warn" data-testid="no-audio">
          <p>
            <b>Your partner can see but not hear what you're sharing.</b> Stop and share again, choosing a Chrome/Edge
            tab with "Share tab audio" ticked.
          </p>
          <ScreenNotes />
        </div>
      )}
      {av.local && av.micOn && !tipDismissed && (
        <p className="banner banner-tip" data-testid="headphones-tip">
          🎧 Use headphones: otherwise your mic picks up the movie and your partner hears it twice.{" "}
          <button className="btn btn-ghost btn-sm" onClick={dismissTip}>
            Got it
          </button>
        </p>
      )}

      <div className="player-meta">
        {sc.sharing && (
          <span className="live-badge" data-testid="sharing">
            ● Sharing screen
          </span>
        )}
        {sync.streamingOut && !sc.sharing && (
          <span className="live-badge" data-testid="streaming">
            ● Live to partner
          </span>
        )}
        {partnerLine && <span data-testid="partner-file">{partnerLine}</span>}
        {sync.driftMs !== undefined && Math.abs(sync.driftMs) < 500 && (
          <span className="in-sync" data-testid="drift">
            In sync (±{Math.abs(sync.driftMs)} ms)
          </span>
        )}
        {hasMovie && (
          <span className="shortcuts">
            <kbd>Space</kbd> play · <kbd>←</kbd>
            <kbd>→</kbd> skip · <kbd>F</kbd> fullscreen · <kbd>M</kbd> mic · <kbd>H</kbd> heart
          </span>
        )}
        {src ? (
          <button className="btn btn-ghost btn-sm" onClick={() => fileInput.current?.click()}>
            Change file
          </button>
        ) : (
          viewing && (
            <button
              className="btn btn-ghost btn-sm"
              title="Play your own copy for full quality and no delay"
              onClick={() => fileInput.current?.click()}
            >
              I have this file too
            </button>
          )
        )}
      </div>
    </section>
  );
}
