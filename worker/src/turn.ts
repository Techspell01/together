/**
 * TURN relay configuration, kept out of the browser bundle.
 *
 * TURN is the fallback for networks where two browsers can't reach each
 * other directly (strict NATs, some college/office/mobile networks). Media
 * relayed through TURN stays end-to-end encrypted (DTLS-SRTP); the relay only
 * forwards packets it can't read.
 *
 * Two ways to configure it (Worker secrets / vars):
 *  1. Cloudflare Realtime TURN: TURN_KEY_ID + TURN_KEY_API_TOKEN. We mint
 *     short-lived credentials per room join, so nothing long-lived is exposed.
 *  2. Any other provider with fixed credentials (Metered Open Relay,
 *     ExpressTURN, your own coturn): TURN_URLS (comma-separated) +
 *     TURN_USERNAME + TURN_CREDENTIAL.
 * Neither set: STUN only (most home networks still work).
 */

export interface TurnEnv {
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  TURN_URLS?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
}

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

/** Credentials live 24h; Cloudflare's maximum is 48h. */
const TTL_SECONDS = 86_400;

/**
 * Browsers block port 53 (DNS), so a TURN URL on it would just time out and
 * slow connection setup. Cloudflare has listed such URLs in the past.
 */
export function withoutPort53(servers: IceServer[]): IceServer[] {
  return servers
    .map((s) => ({ ...s, urls: s.urls.filter((u) => !/:53(\?|$)/.test(u)) }))
    .filter((s) => s.urls.length > 0);
}

/**
 * Secrets pasted or piped into `wrangler secret put` can pick up an invisible
 * trailing newline (PowerShell adds one), which makes a TURN server reject the
 * login with "401 Unauthorized". Real values never start or end with spaces.
 */
const clean = (v: string | undefined) => v?.trim() || undefined;

export function staticIceServers(env: TurnEnv): IceServer[] {
  const [urlList, username, credential] = [clean(env.TURN_URLS), clean(env.TURN_USERNAME), clean(env.TURN_CREDENTIAL)];
  if (!urlList || !username || !credential) return [];
  const urls = urlList.split(",").map((u) => u.trim()).filter(Boolean);
  return urls.length ? [{ urls, username, credential }] : [];
}

export async function cloudflareIceServers(
  env: TurnEnv,
  fetchFn: typeof fetch = fetch,
): Promise<IceServer[]> {
  const [keyId, token] = [clean(env.TURN_KEY_ID), clean(env.TURN_KEY_API_TOKEN)];
  if (!keyId || !token) return [];
  const res = await fetchFn(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${keyId}/credentials/generate-ice-servers`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ttl: TTL_SECONDS }),
    },
  );
  if (!res.ok) return [];
  const body = (await res.json()) as { iceServers?: unknown };
  if (!Array.isArray(body.iceServers)) return [];
  const servers = body.iceServers
    .filter((s): s is { urls: unknown; username?: unknown; credential?: unknown } => typeof s === "object" && s !== null)
    .map((s) => ({
      urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u): u is string => typeof u === "string"),
      username: typeof s.username === "string" ? s.username : undefined,
      credential: typeof s.credential === "string" ? s.credential : undefined,
    }));
  return withoutPort53(servers);
}

/** Whatever is configured, or [] (STUN only). Never throws: a relay outage mustn't block joining. */
export async function getIceServers(env: TurnEnv, fetchFn: typeof fetch = fetch): Promise<IceServer[]> {
  try {
    const cf = await cloudflareIceServers(env, fetchFn);
    return cf.length ? cf : staticIceServers(env);
  } catch {
    return staticIceServers(env);
  }
}
