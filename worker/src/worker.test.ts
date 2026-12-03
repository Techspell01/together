import { describe, expect, it } from "vitest";
import { isAllowedOrigin, RateLimiter } from "./guard";
import { cloudflareIceServers, getIceServers, staticIceServers, withoutPort53 } from "./turn";

describe("isAllowedOrigin", () => {
  it("allows everything when no list is configured (local dev)", () => {
    expect(isAllowedOrigin("https://evil.example", undefined)).toBe(true);
  });
  it("only allows listed origins", () => {
    const list = "https://together.pages.dev, http://localhost:5173/";
    expect(isAllowedOrigin("https://together.pages.dev", list)).toBe(true);
    expect(isAllowedOrigin("http://localhost:5173", list)).toBe(true);
    expect(isAllowedOrigin("https://evil.example", list)).toBe(false);
    expect(isAllowedOrigin(null, list)).toBe(false);
  });
});

describe("RateLimiter", () => {
  it("blocks after the limit and resets after the window", () => {
    const rl = new RateLimiter(3, 60_000);
    expect([1, 2, 3, 4].map(() => rl.allow("1.2.3.4", 0))).toEqual([true, true, true, false]);
    expect(rl.allow("5.6.7.8", 0)).toBe(true); // other people unaffected
    expect(rl.allow("1.2.3.4", 60_000)).toBe(true); // new window
  });
});

describe("TURN config", () => {
  it("drops port-53 URLs browsers can't use", () => {
    expect(withoutPort53([{ urls: ["turn:a:53?transport=udp", "turn:a:3478"] }, { urls: ["turn:b:53"] }])).toEqual([
      { urls: ["turn:a:3478"] },
    ]);
  });

  it("reads fixed credentials from env", () => {
    expect(staticIceServers({ TURN_URLS: "turn:x:3478, turns:x:443", TURN_USERNAME: "u", TURN_CREDENTIAL: "p" })).toEqual([
      { urls: ["turn:x:3478", "turns:x:443"], username: "u", credential: "p" },
    ]);
    expect(staticIceServers({ TURN_URLS: "turn:x:3478" })).toEqual([]); // incomplete = off
  });

  it("ignores invisible whitespace that sneaks into pasted/piped secrets", () => {
    const crlf = String.fromCharCode(13, 10); // what PowerShell appends when piping into a program
    expect(
      staticIceServers({ TURN_URLS: `turn:x:3478${crlf}`, TURN_USERNAME: ` u${crlf}`, TURN_CREDENTIAL: `p=${crlf}` }),
    ).toEqual([{ urls: ["turn:x:3478"], username: "u", credential: "p=" }]);
  });

  it("mints Cloudflare credentials with the key secret, never exposing it", async () => {
    let call: { url: string; init?: RequestInit } | undefined;
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      call = { url, init };
      return new Response(
        JSON.stringify({
          iceServers: [
            { urls: ["stun:stun.cloudflare.com:3478"] },
            { urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turn:turn.cloudflare.com:53?transport=udp"], username: "u1", credential: "c1" },
          ],
        }),
        { status: 201 },
      );
    }) as typeof fetch;
    const servers = await cloudflareIceServers({ TURN_KEY_ID: "kid", TURN_KEY_API_TOKEN: "secret" }, fakeFetch);
    expect(call?.url).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/kid/credentials/generate-ice-servers");
    expect((call?.init?.headers as Record<string, string>).Authorization).toBe("Bearer secret");
    expect(servers).toEqual([
      { urls: ["stun:stun.cloudflare.com:3478"], username: undefined, credential: undefined },
      { urls: ["turn:turn.cloudflare.com:3478?transport=udp"], username: "u1", credential: "c1" },
    ]);
    expect(JSON.stringify(servers)).not.toContain("secret");
  });

  it("falls back to fixed credentials if Cloudflare fails, and never throws", async () => {
    const failing = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    const env = { TURN_KEY_ID: "k", TURN_KEY_API_TOKEN: "t", TURN_URLS: "turn:x:3478", TURN_USERNAME: "u", TURN_CREDENTIAL: "p" };
    expect(await getIceServers(env, failing)).toEqual([{ urls: ["turn:x:3478"], username: "u", credential: "p" }]);
    expect(await getIceServers({}, failing)).toEqual([]);
  });
});
