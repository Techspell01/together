import { chromium } from "@playwright/test";
const PROD = "https://together.together-signal.workers.dev";
const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
const a = await (await browser.newContext()).newPage();
const b = await (await browser.newContext()).newPage();
for (const [n, p] of [["A", a], ["B", b]]) p.on("console", (m) => /peer|turn|ice/i.test(m.text()) && console.log(`[${n}] ${m.text()}`));
await a.goto(`${PROD}/?relay=1`);
await a.getByRole("button", { name: "Create a room" }).click();
await a.waitForSelector('[data-status="waiting"]');
const code = await a.getByTestId("room-code").getAttribute("data-code");
await b.goto(`${PROD}/?relay=1#${code}`);
await b.getByRole("button", { name: "Join" }).click();
await a.waitForTimeout(15000);
for (const [n, p] of [["A", a], ["B", b]]) {
  await p.getByText("Connection details").click();
  await p.waitForTimeout(2500);
  console.log(`----- ${n}\n` + (await p.getByTestId("diagnostics").textContent()));
}
await browser.close();
