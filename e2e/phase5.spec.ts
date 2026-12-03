import { expect, test, type Browser, type Page } from "@playwright/test";
import { closeTracked, track } from "./helpers";

test.afterEach(closeTracked);

async function person(browser: Browser, init?: () => void): Promise<Page> {
  const page = await (await track(browser.newContext())).newPage();
  if (init) await page.addInitScript(init);
  return page;
}

async function createAndJoin(a: Page, b: Page, query = ""): Promise<void> {
  await a.goto(`/${query}`);
  await a.getByRole("button", { name: "Create a room" }).click();
  await expect(a.getByTestId("room-status")).toHaveAttribute("data-status", "waiting");
  const code = (await a.getByTestId("room-code").getAttribute("data-code"))!;
  await b.goto(`/${query}`);
  await b.getByLabel("Room code").fill(code);
  await b.getByRole("button", { name: "Join" }).click();
}

/**
 * Breaks the *first* peer connection on a page: every network address
 * (ICE candidate) from the partner is silently dropped, so it can never
 * connect, the "stuck on linking" case. Later connections work normally.
 */
function breakFirstConnection(): void {
  const Original = window.RTCPeerConnection;
  let created = 0;
  window.RTCPeerConnection = class extends Original {
    constructor(config?: RTCConfiguration) {
      super(config);
      (window as unknown as { pcCount: number }).pcCount = ++created;
      if (created === 1) this.addIceCandidate = async () => {};
    }
  } as typeof RTCPeerConnection;
}

test("a stuck connection is restarted automatically and recovers", async ({ browser }) => {
  test.setTimeout(90_000);
  const a = await person(browser, breakFirstConnection);
  const b = await person(browser, breakFirstConnection);
  await createAndJoin(a, b);

  // It can't connect at first...
  await expect(a.getByTestId("room-status")).toHaveAttribute("data-status", "linking");
  await a.waitForTimeout(5000);
  await expect(a.getByTestId("room-status")).not.toHaveAttribute("data-status", "connected");

  // ...then the watchdog restarts both sides, and the fresh attempt works.
  for (const p of [a, b]) {
    await expect(p.getByTestId("room-status")).toHaveAttribute("data-status", "connected", { timeout: 30_000 });
    expect(await p.evaluate(() => (window as unknown as { pcCount: number }).pcCount)).toBeGreaterThanOrEqual(2);
  }
});

test("a partner who goes silent is flagged as unstable, then recovers", async ({ browser }) => {
  const a = await person(browser);
  const b = await person(browser);
  await createAndJoin(a, b);
  for (const p of [a, b]) await expect(p.getByTestId("room-status")).toHaveAttribute("data-status", "connected");

  // B's messages stop arriving (like a frozen laptop or a dying Wi-Fi link).
  await b.evaluate(() => {
    const w = window as unknown as { realSend: typeof RTCDataChannel.prototype.send };
    w.realSend = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function () {};
  });
  await expect(a.getByTestId("room-status")).toHaveAttribute("data-unstable", "true", { timeout: 12_000 });
  await expect(a.getByTestId("room-status")).toContainText("unstable");

  await b.evaluate(() => {
    RTCDataChannel.prototype.send = (window as unknown as { realSend: typeof RTCDataChannel.prototype.send }).realSend;
  });
  await expect(a.getByTestId("room-status")).toHaveAttribute("data-unstable", "false", { timeout: 8000 });
  await expect(a.getByTestId("room-status")).toContainText("Connected to your partner");
});

test("relay-only test mode without a TURN server explains itself", async ({ browser }) => {
  const a = await person(browser);
  const b = await person(browser);
  await createAndJoin(a, b, "?relay=1");
  for (const p of [a, b]) {
    await expect(p.getByTestId("room-status")).toHaveAttribute("data-status", "failed");
    await expect(p.getByTestId("failed-help")).toContainText("relay-only test mode");
    // The failure is shown right on the player, where people are looking.
    await expect(p.getByTestId("link-note")).toContainText("Can't reach your partner's device");
  }
  // The details panel says why: no relay routes were found.
  await a.getByText("Connection details").click();
  await expect(a.getByTestId("diagnostics")).toContainText("turn=false");
  await expect(a.getByTestId("diagnostics")).toContainText('"localCandidates":{}');
});

test("'Try again' restarts a stuck connection right away", async ({ browser }) => {
  const a = await person(browser, breakFirstConnection);
  const b = await person(browser, breakFirstConnection);
  await createAndJoin(a, b);
  // While stuck, the player says so (after a short grace period)...
  await expect(a.getByTestId("link-note")).toContainText("Connecting to your partner");
  // ...and offers a manual retry, which works long before the 12s watchdog would.
  const clickedAt = Date.now();
  await a.getByRole("button", { name: "Taking long? Try again" }).click();
  for (const p of [a, b]) {
    await expect(p.getByTestId("room-status")).toHaveAttribute("data-status", "connected", { timeout: 8000 });
  }
  expect(Date.now() - clickedAt).toBeLessThan(8000);
  await expect(a.getByTestId("link-note")).toHaveCount(0);
});

test("the app is installable: manifest and icons are served", async ({ request }) => {
  const res = await request.get("/manifest.webmanifest");
  expect(res.ok()).toBe(true);
  const manifest = await res.json();
  expect(manifest).toMatchObject({ name: "Together", display: "standalone", start_url: "./" });
  const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
  expect(sizes).toEqual(expect.arrayContaining(["192x192", "512x512"]));
  for (const icon of manifest.icons) expect((await request.get(`/${icon.src}`)).ok()).toBe(true);
  expect((await request.get("/sw.js")).ok()).toBe(true);
});
