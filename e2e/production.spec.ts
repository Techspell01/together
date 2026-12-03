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
  return (await track(browser.newContext())).newPage();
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
