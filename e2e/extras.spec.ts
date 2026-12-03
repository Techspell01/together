import { expect, test, type Browser, type Page } from "@playwright/test";
import { closeTracked, track } from "./helpers";
import { MOVIE_60 } from "./fixtures";

test.afterEach(closeTracked);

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

test("hearts float inside the player, even in fullscreen; the sender sees theirs too", async ({ browser }) => {
  const [a, b] = await connectedPair(browser);
  await a.getByTestId("file-input").setInputFiles(MOVIE_60);
  await expect(b.getByTestId("remote-video")).toBeVisible();

  await b.getByRole("button", { name: "Enter fullscreen" }).click();
  await expect.poll(() => b.evaluate(() => document.fullscreenElement?.getAttribute("data-testid"))).toBe("stage");

  // Sent from the control bar's heart button.
  await a.getByRole("button", { name: "Send heart" }).click();
  await expect(a.getByTestId("heart-sent")).toBeVisible(); // sender feedback
  await expect(b.getByTestId("nudge")).toBeVisible();
  // It's drawn inside the fullscreen element, so it's actually on screen.
  expect(
    await b.evaluate(() => document.fullscreenElement?.contains(document.querySelector("[data-testid=nudge]")) ?? false),
  ).toBe(true);
  // It can't block clicks on the movie.
  expect(await b.evaluate(() => getComputedStyle(document.querySelector(".hearts")!).pointerEvents)).toBe("none");

  // The H key sends one too.
  await expect(b.getByTestId("nudge")).toHaveCount(0, { timeout: 5000 });
  await a.locator("body").press("h");
  await expect(b.getByTestId("nudge")).toBeVisible();
});

test("'Use your own relay': validate, test, save, use, remove", async ({ browser }) => {
  const [a] = await connectedPair(browser);
  await a.getByText("Use your own relay").click();

  // Friendly validation.
  await a.getByLabel("Relay server").fill("not a host!");
  await a.getByLabel("Relay username").fill("u");
  await a.getByLabel("Relay password").fill("p");
  await a.getByRole("button", { name: "Save" }).click();
  await expect(a.getByTestId("relay-status")).toContainText("doesn't look like a server address");

  // "Test" against a relay that isn't there says so plainly.
  await a.getByLabel("Relay server").fill("127.0.0.1:9");
  await a.getByRole("button", { name: "Test" }).click();
  await expect(a.getByTestId("relay-status")).toContainText("Couldn't reach the relay", { timeout: 15_000 });

  // Saving switches this browser to its own relay.
  await a.getByLabel("Relay server").fill("relay.example.com:3478");
  await a.getByRole("button", { name: "Save" }).click();
  await expect(a.getByTestId("relay-status")).toContainText("Saved in this browser");
  await a.getByText("Connection details").click();
  await expect(a.getByTestId("diagnostics")).toContainText("ownRelay=true");
  await expect(a.getByTestId("diagnostics")).toContainText("turn=true");

  // Remove goes back to the shared relay.
  await a.getByRole("button", { name: "Remove" }).click();
  await expect(a.getByTestId("relay-status")).toContainText("Using the shared relay again");
  await expect(a.getByTestId("diagnostics")).toContainText("ownRelay=false");
});

test("if the app's code fails to load, a Reload message appears instead of a blank page", async ({ browser }) => {
  const page = await person(browser);
  await page.route("**/src/main.tsx*", (route) => route.abort()); // simulate the script failing to load
  await page.goto("/");
  await expect(page.getByText("Together didn't finish loading.")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
});
