import { describe, expect, it } from "vitest";
import { compareVersions } from "./protocol";
import { expectedPosition, planCorrection } from "./sync";

const playing = (position: number, rate = 1) => ({ paused: false, position, rate });
const paused = (position: number) => ({ paused: true, position, rate: 1 });

describe("expectedPosition", () => {
  it("adds travel time while playing, scaled by speed", () => {
    expect(expectedPosition(playing(10), 0.05)).toBeCloseTo(10.05);
    expect(expectedPosition(playing(10, 2), 0.05)).toBeCloseTo(10.1);
  });
  it("doesn't move while paused", () => {
    expect(expectedPosition(paused(10), 0.05)).toBe(10);
  });
});

describe("planCorrection", () => {
  it("leaves small drift alone", () => {
    expect(planCorrection(10.05, false, playing(10), 0, false)).toEqual({ kind: "none" });
  });
  it("seeks when more than 0.5s off", () => {
    expect(planCorrection(13, false, playing(10), 0, false)).toEqual({ kind: "seek", to: 10 });
    expect(planCorrection(9, true, paused(10), 0, false)).toEqual({ kind: "seek", to: 10 });
  });
  it("slows down when a little ahead, speeds up when a little behind", () => {
    expect(planCorrection(10.3, false, playing(10), 0, false)).toEqual({ kind: "nudge", rate: 0.95 });
    expect(planCorrection(9.7, false, playing(10), 0, false)).toEqual({ kind: "nudge", rate: 1.05 });
  });
  it("nudges relative to the chosen speed", () => {
    const c = planCorrection(10.3, false, playing(10, 1.5), 0, false);
    expect(c.kind).toBe("nudge");
    expect(c.kind === "nudge" && c.rate).toBeCloseTo(1.425);
  });
  it("stops nudging once back in range", () => {
    expect(planCorrection(10.05, false, playing(10), 0, true)).toEqual({ kind: "settle" });
  });
  it("accounts for latency", () => {
    // Remote said 10.0, message took 0.4s: they're really at 10.4, and we're at 10.4.
    expect(planCorrection(10.4, false, playing(10), 0.4, false)).toEqual({ kind: "none" });
  });
});

describe("compareVersions", () => {
  it("orders by seq, then by peer id", () => {
    expect(compareVersions({ seq: 2, by: "a" }, { seq: 1, by: "z" })).toBeGreaterThan(0);
    expect(compareVersions({ seq: 1, by: "a" }, { seq: 1, by: "b" })).toBeLessThan(0);
    expect(compareVersions({ seq: 1, by: "a" }, { seq: 1, by: "a" })).toBe(0);
  });
});
