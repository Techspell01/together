import { describe, expect, it } from "vitest";
import { classifyRelayErrors, relayUrls, toIceServer, validateMyRelay } from "./myRelay";
import { getIceServers } from "./iceServers";

describe("relayUrls", () => {
  it("turns host:port into UDP + TCP relay URLs", () => {
    expect(relayUrls("free.expressturn.com:3478")).toEqual([
      "turn:free.expressturn.com:3478?transport=udp",
      "turn:free.expressturn.com:3478?transport=tcp",
    ]);
  });
  it("keeps full turn:/turns: URLs as they are", () => {
    expect(relayUrls("turns:a.com:443?transport=tcp, turn:b.com:80")).toEqual(["turns:a.com:443?transport=tcp", "turn:b.com:80"]);
  });
});

describe("validateMyRelay", () => {
  const ok = { server: "free.expressturn.com:3478", username: "u", credential: "p" };
  it("accepts a normal entry", () => expect(validateMyRelay(ok)).toBeNull());
  it("explains what's missing or wrong", () => {
    expect(validateMyRelay({ ...ok, server: "" })).toMatch(/server/);
    expect(validateMyRelay({ ...ok, server: "not a host!" })).toMatch(/doesn't look like/);
    expect(validateMyRelay({ ...ok, credential: "  " })).toMatch(/password/);
  });
  it("trims pasted whitespace in the ICE config", () => {
    expect(toIceServer({ ...ok, username: " u ", credential: "p\n" })).toMatchObject({ username: "u", credential: "p" });
  });
});

describe("classifyRelayErrors", () => {
  it("tells wrong login from used-up quota from unreachable", () => {
    expect(classifyRelayErrors([701, 401])).toBe("auth");
    expect(classifyRelayErrors([486])).toBe("quota");
    expect(classifyRelayErrors([701])).toBe("unreachable");
  });
});

describe("getIceServers", () => {
  const shared = [{ urls: ["turn:shared:3478"], username: "s", credential: "s" }];
  it("uses the shared relay by default", () => {
    expect(getIceServers(shared).map((s) => s.urls)).toContainEqual(["turn:shared:3478"]);
  });
  it("uses your own relay instead of the shared one, saving the shared quota", () => {
    const mine = { urls: ["turn:mine:3478"], username: "m", credential: "m" };
    const servers = getIceServers(shared, mine);
    expect(servers).toContainEqual(mine);
    expect(servers.map((s) => s.urls)).not.toContainEqual(["turn:shared:3478"]);
  });
});
