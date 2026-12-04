/**
 * How much incoming movie (or screen share) the viewer's browser holds in
 * reserve before showing it (RTCRtpReceiver.jitterBufferTarget).
 *
 * Long or relayed routes (e.g. India → a relay in Europe → India) bring
 * jitter and the odd lost packet. A bigger reserve absorbs those hiccups
 * instead of freezing the picture. The price is that the viewer's picture runs
 * that much behind the sharer's, which doesn't matter for a movie: play,
 * pause and seek stay in sync. Webcams are not buffered like this, so talking
 * never feels delayed.
 */
import type { RouteKind } from "./peer";

export const BUFFER_NEAR_MS = 400;
export const BUFFER_FAR_MS = 700;
export const BUFFER_RELAYED_MS = 1000;

export function streamBufferMs(route: RouteKind | undefined, rttMs: number | undefined): number {
  if (route === "relay" || (rttMs ?? 0) >= 200) return BUFFER_RELAYED_MS;
  if ((rttMs ?? 0) >= 100) return BUFFER_FAR_MS;
  return BUFFER_NEAR_MS;
}
