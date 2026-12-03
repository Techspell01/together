// Renders web/public/icon.svg to the PNG sizes browsers want for an installable
// app, using Playwright's Chromium (already installed for the tests), so the
// project needs no image-processing dependency. Run: node tools/make-icons.mjs
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";

const svg = readFileSync(new URL("../web/public/icon.svg", import.meta.url), "utf8");
// "Maskable" icons get cropped to circles/squircles by Android, so they need
// a full-bleed background and the artwork inside the central safe zone.
const maskable = svg
  .replace('rx="112"', 'rx="0"')
  .replace('<g id="art">', '<g id="art" transform="translate(256 256) scale(0.78) translate(-256 -256)">');

const targets = [
  ["icon-192.png", 192, svg],
  ["icon-512.png", 512, svg],
  ["icon-maskable-512.png", 512, maskable],
  ["apple-touch-icon.png", 180, maskable], // iOS rounds the corners itself
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, size, source] of targets) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${source}`,
  );
  await page.screenshot({ path: `web/public/${name}`, omitBackground: true });
  console.log("wrote", name);
}
await browser.close();
