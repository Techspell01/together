/**
 * Generates small test movies with ffmpeg (from the ffmpeg-static package).
 * `testsrc` draws a running seconds counter, so in a headed run you can see
 * both players show the same number. Files are cached in e2e/.fixtures.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import ffmpegPath from "ffmpeg-static";

export const FIXTURES = path.join(__dirname, ".fixtures");
export const MOVIE_60 = path.join(FIXTURES, "movie-60s.webm");
export const MOVIE_45 = path.join(FIXTURES, "movie-45s.webm");
export const SUBS_SRT = path.join(FIXTURES, "movie.srt");

function makeMovie(file: string, seconds: number): void {
  if (existsSync(file)) return;
  if (!ffmpegPath || !existsSync(ffmpegPath)) {
    throw new Error("ffmpeg binary missing: run `npm install-scripts approve ffmpeg-static && npm rebuild ffmpeg-static`");
  }
  execFileSync(
    ffmpegPath,
    [
      "-y",
      "-f", "lavfi", "-i", `testsrc=size=640x360:rate=25:duration=${seconds}`,
      "-f", "lavfi", "-i", `sine=frequency=330:duration=${seconds}`,
      // VP9 + Opus in WebM: plays in every browser, including Playwright's
      // Chromium, which can't decode H.264 (a licensed codec).
      "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "300k",
      "-g", "25", // a keyframe every second makes seeking precise
      "-c:a", "libopus",
      file,
    ],
    { stdio: "ignore" },
  );
}

export default function globalSetup(): void {
  mkdirSync(FIXTURES, { recursive: true });
  makeMovie(MOVIE_60, 60);
  makeMovie(MOVIE_45, 45);
  writeFileSync(
    SUBS_SRT,
    "1\r\n00:00:00,500 --> 00:00:30,000\r\nHello from the subtitles\r\n\r\n2\r\n00:00:30,000 --> 00:01:00,000\r\nSecond half\r\n",
  );
}
