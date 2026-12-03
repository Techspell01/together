import { expect, test, type Browser, type Page } from "@playwright/test";
import { closeTracked, track } from "./helpers";
import { MOVIE_60 } from "./fixtures";

test.afterEach(closeTracked);

/**
 * The browser's screen picker can't be clicked by automation, so most tests
 * swap getDisplayMedia for a stand-in: an animated canvas ("the shared tab")
 * plus, optionally, a tone as its audio. Everything after that is the app's
 * real code. The last test uses Chrome's real screen capture.
 */
async function person(browser: Browser, share?: { audio: boolean }): Promise<Page> {
  const page = await (await track(browser.newContext())).newPage();
  if (share) {
    await page.addInitScript((withAudio: boolean) => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = 360;
        const ctx = canvas.getContext("2d")!;
        let i = 0;
        setInterval(() => {
          ctx.fillStyle = `hsl(${(i++ * 7) % 360} 70% 45%)`;
          ctx.fillRect(0, 0, 640, 360);
          ctx.fillStyle = "#fff";
          ctx.font = "48px sans-serif";
          ctx.fillText(`Shared tab ${i}`, 40, 190);
        }, 40);
        const stream = canvas.captureStream(25);
        if (withAudio) {
          const ac = new AudioContext();
          const osc = ac.createOscillator();
          const dest = ac.createMediaStreamDestination();
          osc.connect(dest);
          osc.start();
          stream.addTrack(dest.stream.getAudioTracks()[0]);
        }
        return stream;
      };
    }, share.audio);
  }
  return page;
}

async function connect(a: Page, b: Page): Promise<void> {
  await a.goto("/");
  await a.getByRole("button", { name: "Create a room" }).click();
  await expect(a.getByTestId("room-status")).toHaveAttribute("data-status", "waiting");
  const code = (await a.getByTestId("room-code").getAttribute("data-code"))!;
  await b.goto("/");
  await b.getByLabel("Room code").fill(code);
  await b.getByRole("button", { name: "Join" }).click();
  for (const p of [a, b]) await expect(p.getByTestId("room-status")).toHaveAttribute("data-status", "connected");
}

const screenVideo = (page: Page) =>
  page.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>("[data-testid=screen-video]");
    const s = v?.srcObject as MediaStream | null;
    return { width: v?.videoWidth ?? 0, audio: s?.getAudioTracks().length ?? 0, video: s?.getVideoTracks().length ?? 0 };
  });

test("share a tab with sound; partner watches it live; stop sharing", async ({ browser }) => {
  const a = await person(browser, { audio: true });
  const b = await person(browser);
  await connect(a, b);

  await a.getByRole("button", { name: "Share screen" }).click();
  await expect(a.getByTestId("sharing")).toBeVisible();
  await expect(a.getByTestId("screen-preview")).toBeVisible();
  await expect(a.getByTestId("no-audio")).toHaveCount(0);

  await expect(b.getByTestId("partner-file")).toContainText("sharing their screen");
  await expect.poll(async () => (await screenVideo(b)).video).toBe(1);
  await expect.poll(async () => (await screenVideo(b)).audio).toBe(1);
  await expect.poll(async () => (await screenVideo(b)).width).toBeGreaterThan(0); // frames arriving

  await a.getByRole("button", { name: "Stop sharing" }).click();
  await expect(b.getByTestId("screen-video")).toHaveCount(0);
  await expect(a.getByTestId("sharing")).toHaveCount(0);
});

test("sharing without audio warns; the browser's own Stop button ends the share", async ({ browser }) => {
  const a = await person(browser, { audio: false });
  const b = await person(browser);
  await connect(a, b);

  await a.getByRole("button", { name: "Share screen" }).click();
  await expect(a.getByTestId("no-audio")).toContainText("can see but not hear");
  await expect(b.getByTestId("screen-video")).toBeVisible();

  // What the browser's "Stop sharing" bar does: the captured track ends.
  await a.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>("[data-testid=screen-preview]")!;
    const track = (v.srcObject as MediaStream).getVideoTracks()[0];
    track.stop();
    track.dispatchEvent(new Event("ended"));
  });
  await expect(b.getByTestId("screen-video")).toHaveCount(0);
  await expect(a.getByTestId("no-audio")).toHaveCount(0);
});

test("screen share takes over from a movie, and gives it back", async ({ browser }) => {
  const a = await person(browser, { audio: true });
  const b = await person(browser);
  await connect(a, b);
  await a.getByTestId("file-input").setInputFiles(MOVIE_60);
  await expect(b.getByTestId("remote-video")).toBeVisible();
  await b.getByRole("button", { name: "Play" }).click();
  await expect
    .poll(() => a.evaluate(() => document.querySelector<HTMLVideoElement>("[data-testid=local-video]")!.paused))
    .toBe(false);

  await a.getByRole("button", { name: "Share screen" }).click();
  await expect(b.getByTestId("screen-video")).toBeVisible();
  // The movie is paused underneath, and its controls are out of the way.
  await expect
    .poll(() => a.evaluate(() => document.querySelector<HTMLVideoElement>("[data-testid=local-video]")!.paused))
    .toBe(true);
  await expect(b.getByRole("button", { name: "Play" })).toHaveCount(0);

  await a.getByRole("button", { name: "Stop sharing" }).click();
  await expect(b.getByTestId("screen-video")).toHaveCount(0);
  await expect(b.getByTestId("remote-video")).toBeVisible();
  await expect(b.getByRole("button", { name: "Play" })).toBeVisible();
});

test("real Chrome screen capture works end to end", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "uses Chrome's auto-accept capture flag");
  const a = await person(browser);
  const b = await person(browser);
  await connect(a, b);
  await a.getByRole("button", { name: "Share screen" }).click();
  await expect(a.getByTestId("sharing")).toBeVisible();
  await expect.poll(async () => (await screenVideo(b)).width).toBeGreaterThan(0);
});
