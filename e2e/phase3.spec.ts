import { expect, test, type Browser, type Page } from "@playwright/test";
import { closeTracked, track } from "./helpers";
import { MOVIE_60 } from "./fixtures";

test.afterEach(closeTracked);

// The browsers launch with a fake camera (test pattern) and fake mic (a beep);
// see the launch args in playwright.config.ts.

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

/** Size of the partner's webcam picture as decoded on this page (0 = no frames). */
const partnerVideoWidth = (page: Page) =>
  page.evaluate(() => document.querySelector<HTMLVideoElement>("[data-testid=partner-tile] video")?.videoWidth ?? 0);

test("webcams and mics: turn on, see each other, mute and camera off", async ({ browser }) => {
  const [a, b] = await connectedPair(browser);

  // Nothing is requested until someone asks.
  await expect(b.getByTestId("partner-tile")).toHaveAttribute("data-cam", "off");
  await a.getByRole("button", { name: "Turn on camera & mic" }).click();
  await expect(a.getByTestId("self-tile")).toHaveAttribute("data-cam", "on");
  await expect(a.getByTestId("headphones-tip")).toBeVisible();

  // B sees A's camera, with real frames arriving.
  await expect(b.getByTestId("partner-tile")).toHaveAttribute("data-cam", "on");
  await expect.poll(() => partnerVideoWidth(b)).toBeGreaterThan(0);

  // A mutes: B sees the muted icon. A turns the camera off: B sees "Camera off".
  await a.getByRole("button", { name: "Mute mic" }).click();
  await expect(b.getByTestId("partner-tile").getByTitle("Mic off")).toBeVisible();
  await a.getByRole("button", { name: "Turn camera off" }).click();
  await expect(b.getByTestId("partner-tile")).toHaveAttribute("data-cam", "off");
  await expect(b.getByTestId("partner-tile")).toContainText("Camera off");
  await a.getByRole("button", { name: "Turn camera on" }).click();
  await expect(b.getByTestId("partner-tile")).toHaveAttribute("data-cam", "on");

  // Both on camera at once, and B can hide the strip.
  await b.getByRole("button", { name: "Turn on camera & mic" }).click();
  await expect(a.getByTestId("partner-tile")).toHaveAttribute("data-cam", "on");
  await b.getByRole("button", { name: "Hide webcams" }).click();
  await expect(b.getByTestId("cam-strip")).toBeHidden();
  await b.getByRole("button", { name: "Show webcams" }).click();
  await expect(b.getByTestId("cam-strip")).toBeVisible();
});

test("the webcam strip's button works while a movie is loaded (controls don't block it)", async ({ browser }) => {
  const [a, b] = await connectedPair(browser);
  await a.getByTestId("file-input").setInputFiles(MOVIE_60);
  await expect(b.getByTestId("remote-video")).toBeVisible();
  // Regression: the control bar's gradient used to sit over the strip and eat this click.
  await a.getByTestId("self-tile").getByRole("button", { name: "Turn on camera & mic" }).click({ timeout: 5000 });
  await b.getByTestId("self-tile").getByRole("button", { name: "Turn on camera & mic" }).click({ timeout: 5000 });
  await expect(a.getByTestId("partner-tile")).toHaveAttribute("data-cam", "on");
  await expect(b.getByTestId("partner-tile")).toHaveAttribute("data-cam", "on");
});

test("blocked camera permission shows a helpful message", async ({ browser }) => {
  const a = await person(browser);
  await a.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("denied", "NotAllowedError"));
  });
  await a.goto("/");
  await a.getByRole("button", { name: "Create a room" }).click();
  // Alone in the room there's no webcam strip yet; the control bar button works anytime.
  await a.getByRole("button", { name: "Turn on camera" }).click();
  await expect(a.getByTestId("call-error")).toContainText("blocked");
  await expect(a.getByTestId("call-error")).toContainText("address bar");
});

test("cinema mode: fullscreen stage with webcams, controls auto-hide", async ({ browser }) => {
  const [a, b] = await connectedPair(browser);
  await a.getByRole("button", { name: "Turn on camera & mic" }).click();
  await a.getByTestId("file-input").setInputFiles(MOVIE_60);
  await expect(b.getByTestId("remote-video")).toBeVisible();

  await b.getByRole("button", { name: "Enter fullscreen" }).click();
  // The whole stage is fullscreen (not just the <video>), so webcams stay visible.
  await expect
    .poll(() => b.evaluate(() => document.fullscreenElement?.getAttribute("data-testid")))
    .toBe("stage");
  await expect(b.getByTestId("cam-strip")).toBeVisible();

  // Play, keep the mouse still: controls fade away after ~3s.
  await b.getByRole("button", { name: "Play" }).click();
  await expect(b.getByTestId("stage")).toHaveAttribute("data-idle", "true", { timeout: 8000 });
  // Moving the mouse brings them back.
  await b.mouse.move(200, 200);
  await b.mouse.move(260, 240);
  await expect(b.getByTestId("stage")).toHaveAttribute("data-idle", "false");

  await b.getByRole("button", { name: "Exit fullscreen" }).click();
  await expect.poll(() => b.evaluate(() => document.fullscreenElement === null)).toBe(true);
});

test("stream quality is reported on both sides", async ({ browser }) => {
  const [a, b] = await connectedPair(browser);
  await a.getByTestId("file-input").setInputFiles(MOVIE_60);
  await b.getByRole("button", { name: "Play" }).click();
  await expect(a.getByTestId("movie-stats")).toContainText(/sending \d+×\d+ · \d+ fps/);
  await expect(b.getByTestId("movie-stats")).toContainText(/receiving \d+×\d+ · \d+ fps/);
});
