/**
 * Room codes: 6 characters from a 31-symbol alphabet that leaves out
 * look-alikes (0/O, 1/I/L), so a code read out over a call is hard to mistype.
 * 31^6 ≈ 887 million possible codes. Must match CODE_RE in worker/src/index.ts.
 */
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 6;
const CODE_RE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

export function generateRoomCode(): string {
  // Rejection sampling: 256 is not a multiple of 31, so `byte % 31` would make
  // the first 8 symbols slightly more likely. Throwing away bytes >= 248
  // (the largest multiple of 31 below 256) keeps every symbol equally likely.
  const limit = 256 - (256 % CODE_ALPHABET.length);
  let code = "";
  while (code.length < CODE_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      if (byte < limit && code.length < CODE_LENGTH) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    }
  }
  return code;
}

/** Accept "k7q 2mx", "k7q-2mx", etc. */
export function normalizeRoomCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, "");
}

export function isValidRoomCode(code: string): boolean {
  return CODE_RE.test(code);
}
