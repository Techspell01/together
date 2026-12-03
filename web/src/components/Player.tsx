import { useEffect, useRef, useState, type DragEvent } from "react";
import { formatTime } from "../lib/format";
import { useStore } from "../lib/store";
import { subtitleFileToUrl } from "../lib/subtitles";
import type { SyncEngine } from "../lib/sync";

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const VIDEO_ACCEPT = "video/*,.mkv,.mp4,.webm,.mov,.m4v";

interface Props {
  engine: SyncEngine;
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

export function Player({ engine }: Props) {
  const sync = useStore(engine);
  const [file, setFile] = useState<File | null>(null);
  const [src, setSrc] = useState<string>();
  const [subs, setSubs] = useState<string>();
  const [subsOn, setSubsOn] = useState(true);
  const [error, setError] = useState<string>();
  const [scrub, setScrub] = useState<number | null>(null);
  const [volume, setVolume] = useState(1);
  // Callback refs (via useState) so effects re-run when the element mounts.
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [remoteVideo, setRemoteVideo] = useState<HTMLVideoElement | null>(null);
  const [remoteBlocked, setRemoteBlocked] = useState(false);
  const seekRef = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const subsInput = useRef<HTMLInputElement>(null);
  const m = useMediaState(video);

  /** Watching the partner's live stream instead of our own file. */
  const viewing = !src && sync.partnerMovie !== undefined;
  useTicker(viewing && sync.mirror?.s.paused === false);

  // What the controls show: our own <video>, or (viewing) the host's reported state.
  const view = viewing
    ? { time: engine.position(), duration: sync.partner?.duration ?? 0, paused: sync.mirror?.s.paused ?? true }
    : m;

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

  useEffect(() => {
    const track = video?.textTracks[0];
    if (track) track.mode = subsOn ? "showing" : "hidden";
  }, [video, subs, subsOn]);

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
  const hasMovie = Boolean(src) || viewing;
  useEffect(() => {
    if (!hasMovie) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, select, textarea, button")) return;
      if (e.key === " " || e.key === "k") engine.toggle();
      else if (e.key === "ArrowLeft") engine.seekBy(-5);
      else if (e.key === "ArrowRight") engine.seekBy(5);
      else if (e.key === "j") engine.seekBy(-10);
      else if (e.key === "l") engine.seekBy(10);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine, hasMovie]);

  const pickFile = (f: File | undefined) => f && setFile(f);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    pickFile(e.dataTransfer.files[0]);
  };
  const loadSubs = async (f: File | undefined) => {
    if (!f) return;
    setSubs(await subtitleFileToUrl(f));
    setSubsOn(true);
  };

  let partnerLine: string | null = null;
  if (viewing) partnerLine = `Watching "${sync.partner?.name ?? "your partner's movie"}" live from your partner.`;
  else if (sync.streamingOut) partnerLine = "Your partner is watching your movie live.";
  else if (sync.partnerConnected && sync.partner) {
    partnerLine = `Partner's file: ${sync.partner.name} (${formatTime(sync.partner.duration)})`;
  }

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

      <div className="stage" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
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
          <div className="dropzone">
            {sync.partner && sync.partnerConnected ? (
              <p className="dropzone-title">Connecting to your partner's movie…</p>
            ) : (
              <>
                <p className="dropzone-title">Pick a movie to watch together</p>
                <p className="hint">
                  Your partner sees it live, and either of you can pause, play or skip. It goes straight from your
                  computer to theirs, never through a server.
                </p>
                <button className="btn btn-primary" onClick={() => fileInput.current?.click()}>
                  Choose video file
                </button>
                <p className="hint">or drop it here</p>
              </>
            )}
          </div>
        )}

        {(sync.needsGesture || (viewing && remoteBlocked)) && (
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

        {hasMovie && (
          <div className="controls">
            <button
              className="ctl"
              aria-label={view.paused ? "Play" : "Pause"}
              onClick={() => (view.paused ? engine.play() : engine.pause())}
            >
              {view.paused ? "▶" : "❚❚"}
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
            <span className="time">{formatTime(view.duration)}</span>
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
            <input
              className="volume"
              type="range"
              aria-label="Volume"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
            />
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
          </div>
        )}
      </div>

      {error && <p className="banner banner-bad">{error}</p>}

      <div className="player-meta">
        {sync.streamingOut && (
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
