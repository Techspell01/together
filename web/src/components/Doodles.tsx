import type { ReactElement } from "react";

/**
 * Decorative hand-drawn doodles scattered around the start page (original
 * artwork). Purely decorative: hidden from screen readers.
 */
const common = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2.2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

const shapes: Record<string, ReactElement> = {
  popcorn: (
    <>
      <path d="M11 21l3.6 22.4c5.5 1 11.4 1 17 0L36 21" />
      <path d="M18 22l2 21M24.6 22l-.4 21.6M30.5 22l-2 21" />
      <path d="M10.4 21.4c-2.6-3.6.4-8 4.5-6.6.2-4.6 6.3-6.4 8.5-2.3 2.4-4.2 8.5-3.2 8.8 1.4 4.4-1.6 7.8 3 5.3 7" />
    </>
  ),
  star: <path d="M24 5.2l5.4 12.1 13.1 1.5-9.8 8.9 2.9 13-11.6-6.8-11.6 6.8 2.8-13-9.8-8.8 13.1-1.6z" />,
  clapper: (
    <>
      <path d="M7.6 20.4c10.9-.5 21.8-.5 32.8 0 .4 6.7.4 13.4 0 20.2-10.9.4-21.8.4-32.8 0-.4-6.8-.4-13.5 0-20.2z" />
      <path d="M7.4 20.2l-1.2-7.4 31.9-5 1.3 7.3M13.2 11.9l4.3 6.2M21.5 10.6l4.3 6.2M29.8 9.4l4.2 6.1" />
    </>
  ),
  notes: (
    <>
      <path d="M17.2 33.6V12.2l18.2-4.6v21.2M17.3 18.4l18-4.5" />
      <path d="M17.2 33.6c.1 2.3-2 4.1-4.6 4.1s-4.5-1.6-4.5-3.8 2.1-4 4.7-4c2.4 0 4.3 1.6 4.4 3.7zM35.4 28.8c.1 2.3-2 4.1-4.6 4.1s-4.5-1.6-4.5-3.8 2.1-4 4.7-4c2.4 0 4.3 1.6 4.4 3.7z" />
    </>
  ),
  plane: <path d="M5.6 22.6l36.6-15.2-11.5 33-8.4-12.8zM22.3 27.6L42 7.6M22.3 27.6l-1 9.6 4.8-5.8" />,
  heart: (
    <>
      <path d="M24 41C13.2 33.6 6.4 26.6 7 18.4c.4-5.8 4.8-9.6 9.8-9.2 3.2.2 5.6 2 7.2 4.8 1.6-3 4.2-4.8 7.6-4.8 5.2 0 9.2 4.2 9.2 9.8 0 8-7.2 14.8-16.8 22z" />
      <path d="M15 20.4l6.8-.6M14.8 25.8l13.2-.8M18.8 31.2l9.2-.6" strokeWidth={1.8} />
    </>
  ),
};

export function Doodle({ name, className }: { name: keyof typeof shapes; className?: string }) {
  return (
    <svg className={`doodle ${className ?? ""}`} viewBox="0 0 48 48" aria-hidden {...common}>
      {shapes[name]}
    </svg>
  );
}

/** The squiggly underline under the brand name. */
export function Scribble() {
  return (
    <svg className="scribble" viewBox="0 0 200 16" aria-hidden {...common} strokeWidth={3}>
      <path d="M4 10.5c18-4.6 36-5.4 54-2.4 16 2.6 31 3 47-.6 18-4 38-5.2 57-1.4 12 2.4 24 2.8 34 .8" />
    </svg>
  );
}
