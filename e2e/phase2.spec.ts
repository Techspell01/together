import { expect, test, type Browser, type Page } from "@playwright/test";
import { MOVIE_45, MOVIE_60, SUBS_SRT } from "./fixtures";

interface VideoState {
  t: number;
  paused: boolean;
  rate: number;
}

async function person(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage();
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
  await expect.poll(() => page.evaluate(() => document.querySelector("video")?.readyState ?? 0)).toBeGreaterThanOrEqual(1);
}

const video = (page: Page): Promise<VideoState> =>
  page.evaluate(() => {
    const v = document.querySelector("video")!;
    return { t: v.currentTime, paused: v.paused, rate: v.playbackRate };
  });

/** |A - B| in seconds, sampling A on both sides of B to cancel the sampling delay. */
async function gap(a: Page, b: Page): Promise<number> {
  const a1 = (await video(a)).t;
  const bt = (await video(b)).t;
  const a2 = (await video(a)).t;
  return Math.abs((a1 + a2) / 2 - bt);
}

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
  await b.evaluate(() => {
    document.querySelector("video")!.currentTime += 3;
  });
  expect(await gap(a, b)).toBeGreaterThan(2);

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
    .poll(() => a.evaluate(() => document.querySelector("video")!.textTracks[0]?.cues?.length ?? 0))
    .toBe(2);
});
