import type { BrowserContext } from "@playwright/test";

/**
 * Every test opens its own browser profiles ("people"). Unless they're
 * closed afterwards, they keep streaming video and webcams in the background
 * and slow down every later test. Wrap each newContext() in track(), and
 * register `test.afterEach(closeTracked)` in the spec file.
 */
const open: BrowserContext[] = [];

export async function track(context: Promise<BrowserContext>): Promise<BrowserContext> {
  const ctx = await context;
  open.push(ctx);
  return ctx;
}

export async function closeTracked(): Promise<void> {
  await Promise.all(open.splice(0).map((ctx) => ctx.close().catch(() => {})));
}
