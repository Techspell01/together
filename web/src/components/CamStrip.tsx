import { useEffect, useState, type ReactNode } from "react";
import type { CallEngine } from "../lib/call";
import { useStore } from "../lib/store";
import { MicIcon } from "./icons";

interface TileProps {
  label: string;
  stream?: MediaStream;
  camOn: boolean;
  micOn: boolean;
  /** Our own tile: muted (or we'd hear ourselves) and mirrored like a mirror. */
  self?: boolean;
  volume?: number;
  placeholder: ReactNode;
  testId: string;
}

function CamTile({ label, stream, camOn, micOn, self = false, volume, placeholder, testId }: TileProps) {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!video || video.srcObject === (stream ?? null)) return;
    video.srcObject = stream ?? null;
    if (stream) video.play().catch(() => {}); // retried by autoPlay once allowed
  }, [video, stream]);

  useEffect(() => {
    if (video && volume !== undefined) video.volume = volume;
  }, [video, volume]);

  const showVideo = Boolean(stream) && camOn;
  return (
    <div className="cam-tile" data-testid={testId} data-cam={showVideo ? "on" : "off"}>
      {/* Stays mounted (just hidden) when the camera is off, so the partner's
          voice keeps playing through it. */}
      <video ref={setVideo} autoPlay playsInline muted={self} className={self ? "mirrored" : undefined} hidden={!showVideo} />
      {!showVideo && <div className="cam-off">{placeholder}</div>}
      <span className="cam-label">
        {label}
        {stream && !micOn && (
          <span className="cam-muted" title="Mic off">
            <MicIcon off />
          </span>
        )}
      </span>
    </div>
  );
}

interface Props {
  call: CallEngine;
  partnerPresent: boolean;
}

/** The bottom-docked, see-through strip with both webcams. */
export function CamStrip({ call, partnerPresent }: Props) {
  const c = useStore(call);
  const [partnerVolume, setPartnerVolume] = useState(1);

  return (
    <div className="cam-strip" data-testid="cam-strip">
      <CamTile
        label="You"
        self
        testId="self-tile"
        stream={c.local}
        camOn={c.camOn}
        micOn={c.micOn}
        placeholder={
          c.local ? (
            "Camera off"
          ) : (
            <button className="btn btn-primary btn-sm" onClick={() => void call.start()} disabled={c.requesting}>
              {c.requesting ? "Allow in the browser…" : "Turn on camera & mic"}
            </button>
          )
        }
      />
      {partnerPresent && (
        <div className="cam-partner">
          <CamTile
            label="Partner"
            testId="partner-tile"
            stream={c.partnerStream}
            camOn={c.partnerCam}
            micOn={c.partnerMic}
            volume={partnerVolume}
            placeholder={c.partnerStream ? "Camera off" : "Camera not on yet"}
          />
          {c.partnerStream && c.partnerMic && (
            <input
              className="voice-volume"
              type="range"
              aria-label="Partner volume"
              title="Partner's voice volume"
              min={0}
              max={1}
              step={0.05}
              value={partnerVolume}
              onChange={(e) => setPartnerVolume(Number(e.target.value))}
            />
          )}
        </div>
      )}
    </div>
  );
}
