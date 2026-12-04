import { expect, test, type Browser, type Page } from "@playwright/test";
import { closeTracked, track } from "./helpers";
import { MOVIE_60 } from "./fixtures";

test.afterEach(closeTracked);

/**
 * Smoke test for the deployed site (real Cloudflare Worker, real HTTPS).
 * Skipped unless you say where the site is:
 *   PowerShell: $env:PROD_URL="https://together.together-signal.workers.dev"; npx playwright test production --project=chromium
 *   bash:       PROD_URL=https://... npx playwright test production --project=chromium
 */
const PROD = process.env.PROD_URL?.replace(/\/$/, "");

test.skip(!PROD, "set PROD_URL to test the live site");

async function person(browser: Browser): Promise<Page> {
  const page = await (await track(browser.newContext())).newPage();
  // If the live site ever misbehaves (e.g. right after a deploy), say exactly
  // which file failed or what error the page hit.
  page.on("response", (r) => r.status() >= 400 && console.log(`[live] HTTP ${r.status()} ${r.url()}`));
  page.on("requestfailed", (r) => console.log(`[live] request failed ${r.url()}: ${r.failure()?.errorText}`));
  page.on("pageerror", (e) => console.log(`[live] page error: ${e.message}`));
  return page;
}

test("live site: connect with a code, stream a movie, webcams, both directions", async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await person(browser);
  const b = await person(browser);

  await a.goto(`${PROD}/`);
  await a.getByRole("button", { name: "Create a room" }).click();
  await expect(a.getByTestId("room-status")).toHaveAttribute("data-status", "waiting");
  const code = (await a.getByTestId("room-code").getAttribute("data-code"))!;

  await b.goto(`${PROD}/#${code}`);
  await b.getByRole("button", { name: "Join" }).click();
  for (const p of [a, b]) {
    await expect(p.getByTestId("room-status")).toHaveAttribute("data-status", "connected");
    await expect(p.getByTestId("rtt")).toHaveText(/^\d+ ms$/);
  }

  // A streams a movie; B watches and controls it.
  await a.getByTestId("file-input").setInputFiles(MOVIE_60);
  await expect(b.getByTestId("remote-video")).toBeVisible();
  await b.getByRole("button", { name: "Play" }).click();
  await expect(a.getByRole("status")).toContainText("Partner pressed play");
  await expect(b.getByTestId("movie-stats")).toContainText(/receiving \d+×\d+/);

  // Webcams both ways.
  await a.getByRole("button", { name: "Turn on camera & mic" }).click();
  await b.getByRole("button", { name: "Turn on camera & mic" }).click();
  await expect(a.getByTestId("partner-tile")).toHaveAttribute("data-cam", "on");
  await expect(b.getByTestId("partner-tile")).toHaveAttribute("data-cam", "on");
});

test("live site: installable and served over HTTPS", async ({ request }) => {
  expect(PROD!.startsWith("https://")).toBe(true);
  const manifest = await (await request.get(`${PROD}/manifest.webmanifest`)).json();
  expect(manifest.name).toBe("Together");
  expect((await request.get(`${PROD}/sw.js`)).ok()).toBe(true);
});

test("live site: works through the TURN relay when a direct path is impossible", async ({ browser }) => {
  test.setTimeout(120_000);
  const a = await person(browser);
  const b = await person(browser);
  // ?relay=1 forbids direct connections: everything must go through TURN,
  // exactly like two people on networks that block peer-to-peer.
  await a.goto(`${PROD}/?relay=1`);
  await a.getByRole("button", { name: "Create a room" }).click();
  await expect(a.getByTestId("room-status")).toHaveAttribute("data-status", "waiting");
  const code = (await a.getByTestId("room-code").getAttribute("data-code"))!;
  await b.goto(`${PROD}/?relay=1#${code}`);
  await b.getByRole("button", { name: "Join" }).click();

  for (const p of [a, b]) {
    await expect(p.getByTestId("room-status")).toHaveAttribute("data-status", "connected", { timeout: 30_000 });
    await expect(p.getByTestId("route")).toContainText("Relayed via TURN", { timeout: 15_000 });
  }

  // Movie streams through the relay, and B can control it.
  await a.getByTestId("file-input").setInputFiles(MOVIE_60);
  await expect(b.getByTestId("remote-video")).toBeVisible();
  await b.getByRole("button", { name: "Play" }).click();
  await expect(a.getByRole("status")).toContainText("Partner pressed play");
  await expect
    .poll(() => b.evaluate(() => document.querySelector<HTMLVideoElement>("[data-testid=remote-video]")?.videoWidth ?? 0), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);

  // Webcams through the relay.
  await a.getByTestId("self-tile").getByRole("button", { name: "Turn on camera & mic" }).click();
  await expect(b.getByTestId("partner-tile")).toHaveAttribute("data-cam", "on");

  // Nothing is trimmed on a relay: movie and webcam keep their full ceilings.
  await a.getByText("Connection details").click();
  await expect(a.getByTestId("diagnostics")).toContainText('"movie:video":8000000', { timeout: 15_000 });
  await expect(a.getByTestId("diagnostics")).toContainText('"cam:video":1500000');
  await expect(b.getByTestId("relay-tip")).toContainText("full quality");

  // On a relay the viewer holds ~1s of movie in reserve, so long-distance
  // hiccups don't freeze the picture (webcams stay unbuffered for talking).
  await b.getByText("Connection details").click();
  await expect(b.getByTestId("diagnostics")).toContainText("streamBufferMs=1000", { timeout: 15_000 });
  await expect(b.getByTestId("diagnostics")).toContainText('"video:1000"');
  await expect(b.getByTestId("diagnostics")).toContainText('"audio:1000"');
});
