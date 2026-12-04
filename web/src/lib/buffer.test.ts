import { describe, expect, it } from "vitest";
import { BUFFER_FAR_MS, BUFFER_NEAR_MS, BUFFER_RELAYED_MS, streamBufferMs } from "./buffer";

describe("streamBufferMs", () => {
  it("keeps a small reserve on short direct routes", () => {
    expect(streamBufferMs("srflx", 40)).toBe(BUFFER_NEAR_MS);
    expect(streamBufferMs(undefined, undefined)).toBe(BUFFER_NEAR_MS);
  });
  it("holds more on long routes", () => {
    expect(streamBufferMs("srflx", 150)).toBe(BUFFER_FAR_MS);
    expect(streamBufferMs("srflx", 250)).toBe(BUFFER_RELAYED_MS);
  });
  it("holds the most whenever the movie goes through a relay", () => {
    expect(streamBufferMs("relay", 30)).toBe(BUFFER_RELAYED_MS);
  });
});
