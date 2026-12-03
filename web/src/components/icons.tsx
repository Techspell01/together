/**
 * Hand-drawn icon set (original artwork, 24×24 grid).
 *
 * The paths are deliberately a little uneven, like ink from a marker, and the
 * `wobble` SVG filter (defined once in index.html) roughens the edges further.
 * Colour comes from the surrounding text colour (`currentColor`), so the same
 * icon works as black ink on paper or white ink on the video.
 */
import type { ReactNode } from "react";

function Doodle({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      className="doodle-icon"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

/** A slightly curved slash, for "off" states. */
const Slash = () => <path d="M3.5 3.2c5.6 5.7 11.3 11.6 17 17.6" strokeWidth="2.4" />;

export const MicIcon = ({ off = false }: { off?: boolean }) => (
  <Doodle>
    <path d="M9.2 5.6c0-1.8 1.2-3.1 2.9-3.1s2.8 1.3 2.8 3.1v5.9c0 1.8-1.2 3.1-2.9 3.1s-2.8-1.3-2.8-3.1z" />
    <path d="M5.3 10.8c.2 3.9 3 6.6 6.8 6.5 3.7 0 6.4-2.8 6.6-6.7M12 17.6l.1 3.5M8.6 21.3c2.3-.3 4.5-.3 6.9.1" />
    {off && <Slash />}
  </Doodle>
);

export const CamIcon = ({ off = false }: { off?: boolean }) => (
  <Doodle>
    <path d="M3 7.6c3.7-.4 7.5-.5 11.4-.2.6 0 1 .5 1 1.1.1 2.4.1 4.8-.1 7.2 0 .6-.5 1-1.1 1-3.7.2-7.4.2-11.1-.1-.6 0-1-.5-1-1.1-.2-2.4-.2-4.8 0-7.1 0-.4.4-.8.9-.8z" />
    <path d="M15.6 10.6l5.3-2.8c.1 2.8.1 5.6-.1 8.4l-5.2-2.7" />
    {off && <Slash />}
  </Doodle>
);

export const PeopleIcon = ({ off = false }: { off?: boolean }) => (
  <Doodle>
    <path d="M9 4.6c1.7 0 3 1.4 2.9 3.1 0 1.7-1.4 3-3.1 2.9-1.6 0-2.9-1.4-2.8-3.1 0-1.6 1.4-2.9 3-2.9z" />
    <path d="M3.2 19.8c.3-3.4 2.8-5.6 5.9-5.6 3.2 0 5.6 2.4 5.8 5.7M16.6 6.4c1.3 0 2.3 1.1 2.3 2.4s-1.1 2.3-2.4 2.3M17.2 14.1c2.3.4 3.8 2.4 3.9 5.4" />
    {off && <Slash />}
  </Doodle>
);

export const FullscreenIcon = ({ exit = false }: { exit?: boolean }) => (
  <Doodle>
    {exit ? (
      <path d="M9.1 3.9c.1 1.7.1 3.4-.1 5.1-1.7.2-3.4.2-5.1.1M14.9 3.9c-.1 1.7-.1 3.4.1 5.1 1.7.2 3.4.2 5.1.1M9.1 20.1c.1-1.7.1-3.4-.1-5.1-1.7-.2-3.4-.2-5.1-.1M14.9 20.1c-.1-1.7-.1-3.4.1-5.1 1.7-.2 3.4-.2 5.1-.1" />
    ) : (
      <path d="M3.8 9.2c-.1-1.6-.1-3.3.1-5 1.7-.2 3.4-.2 5.1-.1M20.2 9.1c.1-1.6.1-3.2-.1-4.9-1.7-.2-3.4-.2-5.1-.1M3.9 14.9c-.1 1.6-.1 3.3.1 5 1.7.2 3.4.2 5.1.1M20.1 15c.2 1.6.2 3.2 0 4.9-1.7.2-3.4.2-5.1.1" />
    )}
  </Doodle>
);

export const MonitorIcon = ({ off = false }: { off?: boolean }) => (
  <Doodle>
    <path d="M3.1 4.4c6-.4 12-.4 17.9 0 .4 3.3.4 6.7 0 10.1-6 .3-12 .3-17.9 0-.3-3.4-.3-6.8 0-10.1z" />
    <path d="M8.2 20.6c2.6-.3 5.1-.3 7.7.1M12 15l-.1 5.4" />
    {off && <Slash />}
  </Doodle>
);

export const VolumeIcon = () => (
  <Doodle>
    <path d="M3.6 9.1h3.9l5.1-4.3c.3 4.8.3 9.6 0 14.4l-5.1-4.2H3.5c-.2-2-.2-3.9.1-5.9z" />
    <path d="M16.3 8.8c1.8 1.9 1.8 4.5 0 6.4M19 6.4c3 3.2 3.1 7.8 0 11.2" />
  </Doodle>
);

export const PlayIcon = () => (
  <Doodle>
    <path d="M7.2 4.6c4.4 2.3 8.6 4.8 12.4 7.5-3.9 2.6-8 5.1-12.4 7.4-.3-5-.3-9.9 0-14.9z" fill="currentColor" />
  </Doodle>
);

export const PauseIcon = () => (
  <Doodle>
    <path d="M8.1 5.2c.2 4.6.1 9.1-.1 13.7M15.9 5.1c.1 4.6.1 9.2 0 13.8" strokeWidth="3.4" />
  </Doodle>
);

/**
 * The heart from the app icon: outline plus a few hatching strokes, or
 * `filled` (used for hearts you receive, so they stand out over the movie).
 */
export const HeartIcon = ({ size = 20, filled = false }: { size?: number; filled?: boolean }) => (
  <Doodle size={size}>
    <path
      d="M12 20.3C6.6 16.6 3.2 13.1 3.5 9c.2-2.9 2.4-4.8 4.9-4.6 1.6.1 2.8 1 3.6 2.4.8-1.5 2.1-2.4 3.8-2.4 2.6 0 4.6 2.1 4.6 4.9 0 4-3.6 7.4-8.4 11z"
      fill={filled ? "currentColor" : "none"}
    />
    {!filled && <path d="M7.5 10.2l3.4-.3M7.4 12.9l6.6-.4M9.4 15.6l4.6-.3" strokeWidth="1.6" />}
  </Doodle>
);
