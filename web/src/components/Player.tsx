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

export function Player({ engine }: Props) {
  const sync = useStore(engine);
  const [file, setFile] = useState<File | null>(null);
  const [src, setSrc] = useState<string>();
  const [subs, setSubs] = useState<string>();
  const [subsOn, setSubsOn] = useState(true);
  const [error, setError] = useState<string>();
  const [scrub, setScrub] = useState<number | null>(null);
  const [volume, setVolume] = useState(1);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null); // callback ref: re-runs effects on mount
  const seekRef = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const subsInput = useRef<HTMLInputElement>(null);
  const m = useMediaState(video);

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

  useEffect(() => {
    if (video) video.volume = volume;
  }, [video, volume]);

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
  }, [engine, src]);

  // Keyboard shortcuts, unless the user is typing or focused on a control.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!src || (e.target as HTMLElement).closest("input, select, textarea, button")) return;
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
  }, [engine, src]);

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

  const partnerLine = !sync.partnerConnected
    ? null
    : sync.partner
      ? `Partner's file: ${sync.partner.name} (${formatTime(sync.partner.duration)})`
      : "Your partner hasn't picked their file yet.";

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
        {!src ? (
          <div className="dropzone">
            <p className="dropzone-title">Pick your copy of the movie</p>
            <p className="hint">
              You each choose the same movie from your own computer. Only play/pause/seek is shared. The file never
              leaves your device.
            </p>
            <button className="btn btn-primary" onClick={() => fileInput.current?.click()}>
              Choose video file
            </button>
            <p className="hint">or drop it here</p>
          </div>
        ) : (
          <>
            <video
              ref={setVideo}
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

            {sync.needsGesture && (
              <button className="gesture" onClick={() => engine.resumeAfterGesture()}>
                ▶ Your partner pressed play. Click to start.
              </button>
            )}
            {sync.notice?.text && (
              <div key={sync.notice.id} className="toast" role="status">
                {sync.notice.text}
              </div>
            )}

            <div className="controls">
              <button
                className="ctl"
                aria-label={m.paused ? "Play" : "Pause"}
                onClick={() => (m.paused ? engine.play() : engine.pause())}
              >
                {m.paused ? "▶" : "❚❚"}
              </button>
              <span className="time">{formatTime(scrub ?? m.time)}</span>
              <input
                ref={seekRef}
                className="seek"
                type="range"
                aria-label="Seek"
                min={0}
                max={m.duration || 0}
                step={0.1}
                value={scrub ?? m.time}
                onChange={(e) => setScrub(Number(e.target.value))}
              />
              <span className="time">{formatTime(m.duration)}</span>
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
              {subs ? (
                <button className="ctl ctl-text" aria-pressed={subsOn} onClick={() => setSubsOn(!subsOn)}>
                  CC {subsOn ? "on" : "off"}
                </button>
              ) : (
                <button className="ctl ctl-text" onClick={() => subsInput.current?.click()}>
                  + Subtitles
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {error && <p className="banner banner-bad">{error}</p>}

      <div className="player-meta">
        {partnerLine && <span data-testid="partner-file">{partnerLine}</span>}
        {sync.driftMs !== undefined && Math.abs(sync.driftMs) < 500 && (
          <span className="in-sync" data-testid="drift">
            In sync (±{Math.abs(sync.driftMs)} ms)
          </span>
        )}
        {src && (
          <button className="btn btn-ghost btn-sm" onClick={() => fileInput.current?.click()}>
            Change file
          </button>
        )}
      </div>
    </section>
  );
}
