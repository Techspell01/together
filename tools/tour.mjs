// A slow, visible walkthrough of the app: two browser windows side by side,
// "you" on the left and "your partner" on the right. Run: npm run tour
// (needs `npm run dev` running). Screenshots go to TOUR_SHOTS if set.
import { chromium } from "@playwright/test";
import path from "node:path";

const URL = process.env.TOUR_URL ?? "http://localhost:5173";
const SHOTS = process.env.TOUR_SHOTS;
const MOVIE = path.resolve("e2e/.fixtures/movie-60s.webm");
const args = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"];
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const say = (msg) => console.log(`▸ ${msg}`);

const left = await chromium.launch({ headless: false, slowMo: 250, args: [...args, "--window-position=0,0", "--window-size=960,1040"] });
const right = await chromium.launch({ headless: false, slowMo: 250, args: [...args, "--window-position=960,0", "--window-size=960,1040"] });
const a = await (await left.newContext({ viewport: null })).newPage();
const b = await (await right.newContext({ viewport: null })).newPage();

say("Start page: doodles draw themselves");
await a.goto(URL);
await b.goto(URL);
await pause(2500);
await shot(a, "1-home");

say("You create a room; the code writes itself in");
await a.getByRole("button", { name: "Create a room" }).click();
await a.waitForSelector('[data-status="waiting"]');
await pause(1500);
await shot(a, "2-waiting");
const code = await a.getByTestId("room-code").getAttribute("data-code");

say(`Partner types the code ${code}`);
await b.getByLabel("Room code").pressSequentially(code.toLowerCase(), { delay: 120 });
await b.getByRole("button", { name: "Join" }).click();
await a.waitForSelector('[data-status="connected"]');
await pause(1200);

say("You pick a movie; partner sees it live");
await a.getByTestId("file-input").setInputFiles(MOVIE);
await b.waitForSelector("[data-testid=remote-video]");
await pause(800);

say("Both turn on camera & mic");
await a.getByTestId("self-tile").getByRole("button", { name: "Turn on camera & mic" }).click();
await b.getByTestId("self-tile").getByRole("button", { name: "Turn on camera & mic" }).click();
await pause(1200);

say("Partner presses play: a sticky note tells you");
await b.getByRole("button", { name: "Play" }).click();
await pause(1800);
await shot(a, "3-watching-host");
await shot(b, "4-watching-viewer");

say("Partner sends a heart");
await b.getByRole("button", { name: /Send a heart/ }).click();
await pause(1500);

say("Partner jumps to 0:30");
await b.getByLabel("Seek").fill("30");
await pause(2500);

say("Cinema mode on the partner's side");
await b.getByRole("button", { name: "Enter fullscreen" }).click();
await pause(4500); // controls fade away after 3s of no mouse movement
await shot(b, "5-cinema");
await b.mouse.move(400, 400);
await pause(1200);
await b.getByRole("button", { name: "Exit fullscreen" }).click();

say("Done. Windows close in 10 seconds.");
await pause(10000);
await left.close();
await right.close();
