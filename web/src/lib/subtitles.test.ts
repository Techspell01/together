import { describe, expect, it } from "vitest";
import { srtToVtt } from "./subtitles";

describe("srtToVtt", () => {
  it("adds the header and converts timestamps", () => {
    const srt = "1\r\n00:00:01,000 --> 00:00:02,500\r\nHello\r\n\r\n2\r\n1:02:03,456 --> 1:02:04,000\r\nBye\r\n";
    expect(srtToVtt(srt)).toBe(
      "WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nHello\n\n2\n01:02:03.456 --> 01:02:04.000\nBye\n",
    );
  });
});
