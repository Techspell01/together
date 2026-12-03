import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests run two (or three) separate browser contexts, which are
 * like separate browser profiles, so they behave as different people.
 * Playwright starts the signaling worker and the web app automatically.
 */
/** `SLOWMO=400 npx playwright test --headed` pauses 400ms per action so you can watch. */
const slowMo = Number(process.env.SLOWMO ?? 0);

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/fixtures.ts",
  timeout: 60_000,
  expect: { timeout: 20_000 },
  workers: 1, // tests share one local signaling server
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:5173",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: {
          slowMo,
          args: [
            // Fake camera/mic for later phases, no permission popups.
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
          ],
        },
      },
    },
    {
      // Your real installed Edge (Chromium-based), not a test build.
      name: "edge",
      use: {
        ...devices["Desktop Edge"],
        channel: "msedge",
        launchOptions: {
          slowMo,
          args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
        },
      },
    },
    // Firefox is not in the automated run: Playwright's patched Firefox build
    // gathers zero ICE candidates on this machine (verified with a diagnostic
    // that logged signaling working but no candidates), so WebRTC can't connect
    // in it. Firefox is checked by hand in a real Firefox install instead.
  ],
  webServer: [
    {
      command: "npm run dev -w worker",
      url: "http://127.0.0.1:8787/health",
      reuseExistingServer: true,
      timeout: 120_000,
      env: { WRANGLER_SEND_METRICS: "false" },
    },
    {
      command: "npm run dev -w web",
      url: "http://localhost:5173",
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
});
