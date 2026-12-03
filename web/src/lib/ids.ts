/**
 * Random IDs that also work over plain http on a LAN IP (handy when testing
 * from a phone). crypto.randomUUID() only exists in secure contexts, but
 * crypto.getRandomValues() works everywhere.
 */
export function randomId(bytes = 12): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...buf)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const PEER_KEY = "together:peerId";
const ROOM_KEY = "together:room";

/**
 * One ID per browser tab. sessionStorage survives a refresh but not a new tab,
 * so a refreshed tab reclaims its own seat instead of looking like a third person.
 */
export function tabPeerId(): string {
  try {
    const existing = sessionStorage.getItem(PEER_KEY);
    if (existing) return existing;
    const id = randomId();
    sessionStorage.setItem(PEER_KEY, id);
    return id;
  } catch {
    return randomId(); // storage blocked: still works, just no seat reclaim
  }
}

/** Remember which room this tab is in, so a refresh rejoins automatically. */
export function rememberRoom(code: string | null): void {
  try {
    if (code) sessionStorage.setItem(ROOM_KEY, code);
    else sessionStorage.removeItem(ROOM_KEY);
  } catch {
    /* ignore */
  }
}

export function rememberedRoom(): string | null {
  try {
    return sessionStorage.getItem(ROOM_KEY);
  } catch {
    return null;
  }
}
