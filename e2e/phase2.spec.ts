import { expect, test, type Browser, type Page } from "@playwright/test";
import { closeTracked, track } from "./helpers";
import { MOVIE_45, MOVIE_60, SUBS_SRT } from "./fixtures";

test.afterEach(closeTracked);

interface VideoState {
  t: number;
  paused: boolean;
  rate: number;
}

async function person(browser: Browser): Promise<Page> {
  return (await track(browser.newContext())).newPage();
}

async function connectedPair(browser: Browser): Promise<[Page, Page]> {
  const a = await person(browser);
  const b = await person(browser);
  await a.goto("/");
  await a.getByRole("button", { name: "Create a room" }).click();
  await expect(a.getByTestId("room-status")).toHaveAttribute("data-status", "waiting");
  const code = (await a.getByTestId("room-code").getAttribute("data-code"))!;
  await b.goto("/");
  await b.getByLabel("Room code").fill(code);
  await b.getByRole("button", { name: "Join" }).click();
  for (const p of [a, b]) await expect(p.getByTestId("room-status")).toHaveAttribute("data-status", "connected");
  return [a, b];
}

async function loadMovie(page: Page, file: string): Promise<void> {
  await page.getByTestId("file-input").setInputFiles(file);
  await expect.poll(() => page.evaluate(() => document.querySelector<HTMLVideoElement>("[data-testid=local-video]")?.readyState ?? 0)).toBeGreaterThanOrEqual(1);
}

const video = (page: Page): Promise<VideoState> =>
  page.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>("[data-testid=local-video]")!;
    return { t: v.currentTime, paused: v.paused, rate: v.playbackRate };
  });

/** |A - B| in seconds, sampling A on both sides of B to cancel the sampling delay. */
async function gap(a: Page, b: Page): Promise<number> {
  const a1 = (await video(a)).t;
  const bt = (await video(b)).t;
  const a2 = (await video(a)).t;
  return Math.abs((a1 + a2) / 2 - bt);
}

const remoteVideo = (page: Page) =>
  page.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>("[data-testid=remote-video]");
    const stream = v?.srcObject as MediaStream | null;
    return {
      width: v?.videoWidth ?? 0,
      audioTracks: stream?.getAudioTracks().length ?? 0,
      videoTracks: stream?.getVideoTracks().length ?? 0,
    };
  });

test("only one person picks the movie; the partner watches it live and controls it", async ({ browser }) => {
  const [a, b] = await connectedPair(browser);
  await loadMovie(a, MOVIE_60);

  // B never picks a file, yet sees A's movie (video + audio) arriving live.
  await expect(a.getByTestId("streaming")).toBeVisible();
  await expect(b.getByTestId("remote-video")).toBeVisible();
  await expect(b.getByTestId("partner-file")).toContainText("live from your partner");
  await expect.poll(async () => (await remoteVideo(b)).videoTracks).toBe(1);
  await expect.poll(async () => (await remoteVideo(b)).audioTracks).toBe(1);

  // B's buttons drive A's real movie.
  await b.getByRole("button", { name: "Play" }).click();
  await expect.poll(async () => (await video(a)).paused).toBe(false);
  await expect(a.getByRole("status")).toContainText("Partner pressed play");
  await expect.poll(async () => (await remoteVideo(b)).width).toBeGreaterThan(0); // frames are flowing
  await expect(b.getByRole("button", { name: "Pause" })).toBeVisible(); // B's controls follow A

  await b.getByLabel("Seek").fill("40");
  await expect.poll(async () => (await video(a)).t).toBeGreaterThan(39.5);
  await b.getByRole("button", { name: "Pause" }).click();
  await expect.poll(async () => (await video(a)).paused).toBe(true);
  await expect(b.locator(".time").first()).toHaveText(/^0:4\d$/); // B's clock shows A's position

  // A's controls drive the stream too.
  await a.getByRole("button", { name: "Play" }).click();
  await expect(b.getByRole("status")).toContainText("Partner pressed play");
  await expect(b.getByRole("button", { name: "Pause" })).toBeVisible();

  // If B loads the same file after all, they switch to full-quality local sync.
  await loadMovie(b, MOVIE_60);
  await expect(a.getByTestId("streaming")).toBeHidden();
  await expect(b.getByTestId("remote-video")).toHaveCount(0);
  await expect.poll(() => gap(a, b), { timeout: 8000 }).toBeLessThan(0.5);
  expect((await video(b)).paused).toBe(false);
});

test("play, pause, seek and speed stay in sync both ways", async ({ browser }) => {
  const [a, b] = await connectedPair(browser);
  await loadMovie(a, MOVIE_60);
  await loadMovie(b, MOVIE_60);
  await expect(a.getByTestId("partner-file")).toContainText("movie-60s.webm");

  // A presses play -> B starts too.
  await a.getByRole("button", { name: "Play" }).click();
  await expect.poll(async () => (await video(b)).paused).toBe(false);
  await expect(b.getByRole("status")).toContainText("Partner pressed play");
  await a.waitForTimeout(2500);
  expect(await gap(a, b)).toBeLessThan(0.5);

  // A pauses -> both freeze on (nearly) the same frame.
  await a.getByRole("button", { name: "Pause" }).click();
  await expect.poll(async () => (await video(b)).paused).toBe(true);
  expect(await gap(a, b)).toBeLessThan(0.15);

  // B seeks to 0:30 -> A follows.
  await b.getByLabel("Seek").fill("30");
  await expect.poll(async () => (await video(a)).t).toBeCloseTo(30, 0);

  // B changes speed -> A follows.
  await b.getByLabel("Playback speed").selectOption("1.5");
  await expect.poll(async () => (await video(a)).rate).toBe(1.5);

  // B plays -> A plays, and they stay together at 1.5x.
  await b.getByRole("button", { name: "Play" }).click();
  await expect.poll(async () => (await video(a)).paused).toBe(false);
  await a.waitForTimeout(3000);
  expect(await gap(a, b)).toBeLessThan(0.5);
});

test("drift is corrected automatically", async ({ browser }) => {
  const [a, b] = await connectedPair(browser);
  await loadMovie(a, MOVIE_60);
  await loadMovie(b, MOVIE_60);
  await a.getByRole("button", { name: "Play" }).click(); // A is now the reference clock
  await expect.poll(async () => (await video(b)).paused).toBe(false);

  // Knock B 3 seconds off behind the sync engine's back, like a long stall would.
  // (Checked inside the same step: a heartbeat can arrive and fix it within
  // milliseconds, which is the point, so measuring afterwards would race.)
  const jumped = await b.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>("[data-testid=local-video]")!;
    const before = v.currentTime;
    v.currentTime += 3;
    return v.currentTime - before;
  });
  expect(jumped).toBeGreaterThan(2.5);

  // Within a couple of heartbeats B is pulled back.
  await expect.poll(() => gap(a, b), { timeout: 8000 }).toBeLessThan(0.5);
  await expect(b.getByTestId("drift")).toBeVisible();
});

test("a partner who loads their file late jumps to the right spot", async ({ browser }) => {
  const [a, b] = await connectedPair(browser);
  await loadMovie(a, MOVIE_60);
  await a.getByLabel("Seek").fill("20");
  await a.getByRole("button", { name: "Play" }).click();
  await expect(b.getByTestId("partner-file")).toContainText("movie-60s.webm");

  await a.waitForTimeout(1500);
  await loadMovie(b, MOVIE_60);
  await expect.poll(async () => (await video(b)).paused).toBe(false);
  await expect.poll(() => gap(a, b)).toBeLessThan(0.5);
  expect((await video(b)).t).toBeGreaterThan(20);
});

test("different-length files show a warning on both sides", async ({ browser }) => {
  const [a, b] = await connectedPair(browser);
  await loadMovie(a, MOVIE_60);
  await loadMovie(b, MOVIE_45);
  for (const p of [a, b]) await expect(p.getByTestId("mismatch")).toContainText("differ in length by 15s");
});

test("SRT subtitles load and show", async ({ browser }) => {
  const a = await person(browser);
  await a.goto("/");
  await a.getByRole("button", { name: "Create a room" }).click();
  await loadMovie(a, MOVIE_60);
  await a.getByTestId("subs-input").setInputFiles(SUBS_SRT);
  await expect(a.getByRole("button", { name: "CC on" })).toBeVisible();
  await expect
    .poll(() => a.evaluate(() => document.querySelector<HTMLVideoElement>("[data-testid=local-video]")!.textTracks[0]?.cues?.length ?? 0))
    .toBe(2);
});
