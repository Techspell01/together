/**
 * Browsers only understand WebVTT subtitles, but most downloadable subtitles
 * are SRT. The formats are nearly identical: VTT needs a "WEBVTT" header and
 * uses "." instead of "," before the milliseconds.
 */
export function srtToVtt(srt: string): string {
  const body = srt
    .replace(/^﻿/, "") // byte-order mark
    .replace(/\r\n?/g, "\n")
    // "1:02:03,456" -> "01:02:03.456" (VTT also wants 2-digit hours)
    .replace(/(\d+):(\d{2}):(\d{2})[,.](\d{3})/g, (_, h: string, m, s, ms) => `${h.padStart(2, "0")}:${m}:${s}.${ms}`);
  return `WEBVTT\n\n${body.trim()}\n`;
}

/** Read a .srt or .vtt file and return a URL a <track> element can load. */
export async function subtitleFileToUrl(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  let text = new TextDecoder("utf-8").decode(bytes);
  // Many older SRTs are Windows-1252, not UTF-8. Decoding them as UTF-8 leaves
  // replacement characters (U+FFFD), so retry with the legacy encoding.
  if (text.includes("�")) text = new TextDecoder("windows-1252").decode(bytes);
  const vtt = text.replace(/^﻿/, "").trimStart().startsWith("WEBVTT") ? text : srtToVtt(text);
  return URL.createObjectURL(new Blob([vtt], { type: "text/vtt" }));
}
