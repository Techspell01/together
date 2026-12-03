/** Minimal stroke icons (24×24 grid), coloured by the surrounding text colour. */
import type { ReactNode } from "react";

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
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

const Slash = () => <path d="M3 3l18 18" />;

export const MicIcon = ({ off = false }: { off?: boolean }) => (
  <Svg>
    <rect x="9" y="2" width="6" height="12" rx="3" />
    <path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4" />
    {off && <Slash />}
  </Svg>
);

export const CamIcon = ({ off = false }: { off?: boolean }) => (
  <Svg>
    <rect x="2" y="6" width="14" height="12" rx="2" />
    <path d="M16 10l6-3v10l-6-3z" />
    {off && <Slash />}
  </Svg>
);

export const PeopleIcon = ({ off = false }: { off?: boolean }) => (
  <Svg>
    <circle cx="9" cy="8" r="3" />
    <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" />
    <circle cx="17" cy="9" r="2.5" />
    <path d="M15.5 14.2c3 .2 5.5 2.6 5.5 5.8" />
    {off && <Slash />}
  </Svg>
);

export const FullscreenIcon = ({ exit = false }: { exit?: boolean }) => (
  <Svg>
    {exit ? (
      <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
    ) : (
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
    )}
  </Svg>
);

export const MonitorIcon = ({ off = false }: { off?: boolean }) => (
  <Svg>
    <rect x="2" y="3" width="20" height="14" rx="2" />
    <path d="M8 21h8M12 17v4" />
    {off && <Slash />}
  </Svg>
);

export const VolumeIcon = () => (
  <Svg>
    <path d="M4 9h4l5-4v14l-5-4H4z" />
    <path d="M17 9a4 4 0 0 1 0 6" />
  </Svg>
);
