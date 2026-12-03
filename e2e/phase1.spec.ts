import { expect, test, type Browser, type Page } from "@playwright/test";
import { closeTracked, track } from "./helpers";

test.afterEach(closeTracked);

/** A fresh, isolated "person" (own storage, own tab). */
async function person(browser: Browser): Promise<Page> {
  const context = await track(browser.newContext());
  return context.newPage();
}

async function createRoom(page: Page): Promise<string> {
  await page.goto("/");
  await page.getByRole("button", { name: "Create a room" }).click();
  await expect(page.getByTestId("room-status")).toHaveAttribute("data-status", "waiting");
  const code = await page.getByTestId("room-code").getAttribute("data-code");
  expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
  return code!;
}

async function joinRoom(page: Page, code: string): Promise<void> {
  await page.goto("/");
  await page.getByLabel("Room code").fill(code.toLowerCase()); // typing in lowercase must still work
  await page.getByRole("button", { name: "Join" }).click();
}

async function expectConnected(page: Page): Promise<void> {
  await expect(page.getByTestId("room-status")).toHaveAttribute("data-status", "connected");
  // A number in ms proves ping/pong made a full round trip over the DataChannel.
  await expect(page.getByTestId("rtt")).toHaveText(/^\d+ ms$/);
  await expect(page.getByTestId("route")).toContainText("Direct");
}

test("two people connect with a room code and exchange messages peer-to-peer", async ({ browser }) => {
  const alice = await person(browser);
  const bob = await person(browser);

  const code = await createRoom(alice);
  await expect(alice).toHaveURL(new RegExp(`#${code}$`));

  await joinRoom(bob, code);
  await expectConnected(alice);
  await expectConnected(bob);

  // Hearts travel both ways over the DataChannel.
  await alice.getByRole("button", { name: /Send a heart/ }).click();
  await expect(bob.getByTestId("nudge")).toBeVisible();
  await bob.getByRole("button", { name: /Send a heart/ }).click();
  await expect(alice.getByTestId("nudge")).toBeVisible();
});

test("the invite link opens straight to a join screen", async ({ browser }) => {
  const alice = await person(browser);
  const bob = await person(browser);
  const code = await createRoom(alice);

  await bob.goto(`/#${code}`);
  await expect(bob.getByText("You've been invited to a room.")).toBeVisible();
  await expect(bob.getByLabel("Room code")).toHaveValue(code);
  await bob.getByRole("button", { name: "Join" }).click();
  await expectConnected(bob);
});

test("a third person is turned away", async ({ browser }) => {
  const alice = await person(browser);
  const bob = await person(browser);
  const eve = await person(browser);
  const code = await createRoom(alice);
  await joinRoom(bob, code);
  await expectConnected(bob);

  await joinRoom(eve, code);
  await expect(eve.getByTestId("room-status")).toHaveAttribute("data-status", "error");
  await expect(eve.getByTestId("room-status")).toContainText("already has two people");
  // ...and the couple is undisturbed.
  await expect(alice.getByTestId("room-status")).toHaveAttribute("data-status", "connected");
});

test("an unknown code says the room doesn't exist", async ({ browser }) => {
  const bob = await person(browser);
  await joinRoom(bob, "ZZZZZZ");
  await expect(bob.getByTestId("room-status")).toHaveAttribute("data-status", "error");
  await expect(bob.getByTestId("room-status")).toContainText("no room with that code");
});

test("partner leaving, then a refresh, both recover", async ({ browser }) => {
  const alice = await person(browser);
  const bob = await person(browser);
  const code = await createRoom(alice);
  await joinRoom(bob, code);
  await expectConnected(alice);

  // Bob refreshes: he lands back in the same room and reconnects.
  await bob.reload();
  await expectConnected(bob);
  await expectConnected(alice);

  // Bob leaves: Alice is told and waits.
  await bob.getByRole("button", { name: "Leave" }).click();
  await expect(alice.getByTestId("room-status")).toHaveAttribute("data-status", "waiting");
  await expect(alice.getByTestId("room-status")).toContainText("partner left");

  // Bob comes back with the code.
  await joinRoom(bob, code);
  await expectConnected(alice);
  await expectConnected(bob);
});
