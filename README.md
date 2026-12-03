# Together

A free, peer-to-peer watch-together app for couples. Two people join with a
6-character room code, then watch in sync, see each other on webcam and talk.
No accounts, no uploads, nothing stored.

**Live:** https://together.together-signal.workers.dev

All six phases are done. One person picks a movie and the partner watches it
live (both can control it), or both load the same file for full-quality sync;
webcams and voice, fullscreen cinema mode, screen share, TURN fallback,
automatic recovery, and it installs as an app. It runs entirely on free tiers.

## How it works

```
 Browser A                                            Browser B
┌──────────────────────┐                            ┌──────────────────────┐
│ React UI             │  1. handshake (WebSocket)  │ React UI             │
│ RoomConnection ──────┼──► Cloudflare Worker  ◄────┼── RoomConnection     │
│ PeerSession          │    + 1 Durable Object      │ PeerSession          │
│ (RTCPeerConnection)  │      per room code         │ (RTCPeerConnection)  │
│   └ DataChannel ─────┼── 2. direct P2P, encrypted ┼── ping / sync / chat │
└──────────────────────┘                            └──────────────────────┘
        STUN (Google, free) lets each browser learn its public address
```

1. **Signaling** (`worker/src/index.ts`). The two browsers swap a few KB of
   WebRTC handshake messages (SDP offer/answer and ICE candidates) through a
   tiny Cloudflare Worker. Each room code is one Durable Object, so the
   2-person cap is enforced on the server. Nothing is logged or stored except a
   "this room exists" timestamp, deleted after 24h unused.
2. **Peer-to-peer** (`web/src/lib/peer.ts`). After the handshake the
   browsers talk directly, encrypted with DTLS. The server never sees any
   media or messages.

| File | What it does |
| --- | --- |
| `web/src/lib/roomCode.ts` | Unbiased random 6-character codes (no 0/O/1/I/L) |
| `web/src/lib/signaling.ts` | `SignalingClient` interface + WebSocket implementation (swappable) |
| `web/src/lib/peer.ts` | RTCPeerConnection with the "perfect negotiation" pattern |
| `web/src/lib/room.ts` | Room state machine; React-free, rendered via `useRoom` |
| `web/src/lib/sync.ts` | Playback sync engine: versions, leader heartbeat, drift correction |
| `web/src/lib/subtitles.ts` | `.srt` to WebVTT conversion (plus Windows-1252 fallback) |
| `web/src/lib/screen.ts` | Screen share: `getDisplayMedia`, stop handling, partner's share |
| `web/src/lib/call.ts` | Webcam + mic: permissions, mute/camera-off, partner state |
| `web/src/components/Player.tsx` | Player: controls, cinema mode (fullscreen + auto-hide) |
| `web/src/components/CamStrip.tsx` | The see-through webcam strip |
| `worker/src/index.ts` | Signaling Worker + `Room` Durable Object |
| `worker/src/turn.ts` | TURN relay credentials (Cloudflare or fixed), kept server-side |
| `worker/src/guard.ts` | Origin allow-list and join rate limiting |
| `web/public/sw.js` | Service worker: installable app, opens offline (caches app files only) |
| `e2e/` | Playwright tests that simulate two (or three) people |

### Two ways to watch (chosen automatically)
**Stream mode: only one of you has the movie.** The host's browser plays
the file and `video.captureStream()` turns the picture and sound into a live
stream, sent over the same direct WebRTC connection (up to 6 Mbps video,
stereo Opus audio). The viewer's buttons send a `cmd` message; the host's
browser applies it to the real movie, so either person can pause, play or
skip.

- Quality depends on the host's **upload** speed.
- For some files (notably VP9 `.webm`), Chrome/Edge capture the picture but
  never pass frames to the WebRTC encoder, so the partner would get sound and a
  black screen. A watchdog notices when no frames go out while playing and
  switches to a **canvas relay**: each frame is drawn onto a hidden canvas and
  the canvas is streamed instead.

**Sync mode: you both have the same file.** Each plays their own copy at
full quality with no delay; only control messages cross the network. If the
viewer loads the file ("I have this file too"), streaming stops and the app
switches to this mode.

### Webcams and cinema mode
- Camera and mic start only when you click (no surprise permission prompt).
  Echo cancellation, noise suppression and auto gain are on. Muting sends
  silence and "camera off" sends black frames (`track.enabled = false`), so
  turning them back on is instant. An `av` message tells the partner, so they
  see "Camera off" rather than a black box.
- **Cinema mode** fullscreens the whole stage `<div>` (video + webcam strip +
  controls), not the `<video>`, so the webcams stay visible. Controls and
  cursor fade out after 3s without movement while playing; subtitles move
  up above the webcam strip.
- Each media "slot" (movie, webcam) is its own pair of WebRTC transceivers,
  identified by the MediaStream id they're sent in.
- The viewer buffers the incoming movie for 0.4s (`jitterBufferTarget`),
  trading a little delay (harmless for a movie) for fewer freezes. A live
  quality line shows resolution, fps, bitrate and what limits them (CPU or
  network).

### Screen share
For anything that isn't a file on your computer (YouTube, a sports stream,
another site's player): share a browser tab, a window or the whole screen
with `getDisplayMedia()`. It goes through its own "screen" slot, so it never
gets mixed up with the movie or webcam. While a share is on, it covers the
movie on both sides (a playing movie is paused first). The browser's own
"Stop sharing" bar ends it cleanly. The picker opens on the Tab list, the
most reliable choice for sound.

**Shortcuts:** Space/K play-pause · ←/→ 5s · J/L 10s · F fullscreen · M mic

### How sync mode keeps two players together

- **Custom controls.** Every user action goes through `SyncEngine.play()` /
  `pause()` / `seek()` / `setRate()`, which broadcast it. We never infer
  intent from the `<video>`'s own events, so applying the partner's action
  can't echo back in a loop.
- **Versions.** Each action carries `{seq, by}`. Only newer versions are
  applied, and simultaneous clicks are settled the same way on both sides
  (higher `seq` wins, then higher peer id).
- **Reference clock.** Whoever acted last sends a heartbeat every 2s. The
  other side compares positions, shifting by half the round-trip time:
  more than 0.5s off means seek; 0.12–0.5s off means play 5% faster or slower
  until caught up (invisible); otherwise do nothing.
- **Late joiner.** On loading a file you send `want-state`, and the partner
  replies with where they are.
- **Different cuts.** File durations are compared; more than 2s apart shows a
  warning on both sides.

### When a direct connection isn't possible: TURN
Most home networks connect directly using STUN. Some (strict college, office
or mobile networks) can't, and then a **TURN relay** forwards the packets. The
media stays end-to-end encrypted; the relay can't read it. Relaying costs
bandwidth, so it's only used when needed.

TURN settings live in the Worker (secrets) and are handed out in the room's
welcome message, so they're never in the app's code or this repo. See
`worker/.dev.vars.example`. Two options:

| | Cloudflare Realtime TURN | Any fixed-credential provider |
| --- | --- | --- |
| Set | `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` | `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` |
| Credentials | short-lived (24h), minted per room | fixed |
| Free tier | first 1,000 GB/month free, then $0.05/GB, **but activating it requires a payment method** (checked Dec 2026) | e.g. **ExpressTURN**: 1,000 GB/month free, no card, port 3478 UDP/TCP (what the live app uses); Metered: 500 MB/month, no card |

How much relay data a movie night uses: streaming a 2-hour film through the
relay is roughly 2–3 GB; if both people play their own copy ("I have this
file too"), only webcams and controls cross the relay, roughly 0.5–1 GB.

Setting fixed credentials (run in `worker/`; values are trimmed, so a stray
newline from pasting can't break the login):
```
npx wrangler secret put TURN_URLS        # turn:host:3478?transport=udp,turn:host:3478?transport=tcp
npx wrangler secret put TURN_USERNAME
npx wrangler secret put TURN_CREDENTIAL
```

To test the relay: open the app with `?relay=1` (e.g. `https://site/?relay=1#CODE`
on both sides). That forces all traffic through TURN; the footer then shows
"Relayed via TURN".

### Spending relay data carefully (so it stays free)
- Relay data is only used when a direct connection is impossible.
- The movie and screen share are **never** reduced on a relay: the viewer gets
  the same quality as the sharer (up to 8 Mbps, about 4–5 GB for a 2-hour movie
  through a relay). Only the webcam tiles use a lower ceiling while relayed
  (0.3 vs 0.9 Mbps, via `setParameters()`, no interruption). The app suggests
  "I have this file too", which keeps the movie off the relay entirely.
- **Use your own relay:** anyone can paste their own free TURN account (e.g.
  ExpressTURN, 1,000 GB/month, no card) in "Use your own relay"; it's tested
  live, stored only in that browser, and replaces the shared relay for them,
  so the shared free quota isn't a ceiling on how many people can use the app.
- If a relay refuses (wrong login `401`, out of quota `486`/`508`), the app says
  which, and offers "Add your own relay".

### Staying connected
- **Stuck handshake:** if two browsers are still "linking" after 12s, one side
  (picked by comparing ids so they never both do it) throws its connection away
  and sends a `reset` signal, and both start fresh; up to 2 restarts, then a
  clear "can't connect" message that explains what to try.
- **Network blips:** ICE restarts automatically when a path fails (e.g. Wi-Fi
  to mobile data). If the partner stops answering pings for 6s, the status
  says "connection is unstable" instead of freezing silently.
- **Refresh / leave / rejoin:** a refreshed tab rejoins its room
  automatically; the partner sees "left" and reconnects when they're back.

### Security & privacy
- WebRTC encrypts all media and messages end to end (DTLS-SRTP), even
  through TURN.
- The Worker never sees media or chat; it stores only a "room exists"
  timestamp, deleted after 24h unused. No analytics, no logs (`observability`
  off).
- `ALLOWED_ORIGINS` stops other websites using your Worker or TURN quota;
  joins are rate-limited per IP (30/min, best effort) to slow down
  code-guessing; rooms hold at most 2 people, enforced server-side.
- Room codes: ~887 million combinations, random from `crypto.getRandomValues`.

### Look and feel
A black-and-white, hand-drawn "doodle" theme: ink on dotted paper, wobbly
borders (uneven `border-radius`), hard offset shadows, and an original
hand-drawn icon set roughened by a small SVG displacement filter (`#wobble` in
`index.html`). Since there's no colour, states are shown by shape and words:
a filled dot means connected, a dashed spinning ring means waiting, a cross
means failed.

Animations use only `transform`, `opacity` and SVG stroke offsets (cheap for
the browser, so they stay smooth during a stream) and switch off when the
system asks for reduced motion: doodles draw themselves, cards pop in, the
room code is "written" letter by letter, toasts land like sticky notes.

Fonts are self-hosted (no third-party requests; they work offline):
[Patrick Hand](https://fonts.google.com/specimen/Patrick+Hand) (SIL Open Font
License) and [Permanent Marker](https://fonts.google.com/specimen/Permanent+Marker)
(Apache 2.0).

### Why these choices
- **Cloudflare Worker for signaling** instead of the public PeerJS server: it's
  free with no card, enforces the 2-person cap server-side, and isn't a shared
  public service that can be flaky. It's behind an interface, so it can be swapped.
- **Raw `RTCPeerConnection`** instead of a wrapper library, so every WebRTC
  step is visible and commented.
- **Room code in the URL hash** (`/#K7Q2MX`): browsers never send the hash
  to the server, so the static host can't log which room anyone opened.

## Run it locally

Requires Node 20+.

```bash
npm install
npm run dev            # signaling worker on :8787 + web app on :5173
```

Open http://localhost:5173 in two browser windows (or one normal + one
private window), create a room in one and join with the code in the other.

### Tests

```bash
npx playwright install chromium        # once
npm test                               # unit tests (sync maths, subtitles, TURN config, guards)
npm run test:e2e                       # headless: Chromium + your installed Edge
SLOWMO=300 npx playwright test --headed   # watch it happen (PowerShell: $env:SLOWMO=300 first)
npx playwright test --ui               # step through tests interactively
npm run tour                           # two visible windows walk through the whole app (needs npm run dev)
```

## Known limitations
- **Without TURN configured**, very strict networks can't connect at all; the
  app says so and suggests another network.
- **Firefox isn't in the automated tests.** Playwright's patched Firefox build
  gathers no ICE candidates on the dev machine, so it gets checked by hand in
  real Firefox.
- **Streaming needs Chrome or Edge on the host's side** (`captureStream`). The
  viewer can use any browser. In stream mode subtitles show only for the host,
  because they're drawn over the video rather than captured into it.
- **Screen-share audio:** a Chrome/Edge *tab* can always share its sound.
  Whole-screen ("system") audio works only in Chrome/Edge on Windows (and
  ChromeOS); macOS can share tab audio only; Firefox and Safari share no audio.
  The app warns when a share has no sound.
- **DRM sites** (Netflix, Prime Video, Disney+, ...) usually appear black when
  shared. That's their copy protection; this app can't and won't bypass it.
- **Screen sharing needs a desktop browser**; phones can watch a share but
  not start one.
- **Use headphones.** Echo cancellation removes your partner's voice from
  your mic, but not the movie playing from your speakers, so without
  headphones they hear the movie twice. The app shows a tip.
- **iPhone Safari** can't fullscreen a `<div>`; cinema mode fills the browser
  window instead.
- **Testing on one computer** makes stream quality look worse than it is: the
  same CPU decodes, re-encodes and decodes again, and WebRTC lowers the
  resolution to keep the picture smooth (the quality line says "limited by CPU").
- **Video formats** are whatever the browser can decode. MP4 (H.264/AAC)
  and WebM play everywhere; MKV plays in Chrome/Edge only if its codecs are
  supported. HEVC/AC3/DTS often aren't, and the app says so.
- `npm audit` flags `ws` inside miniflare, wrangler's local simulator. It's
  dev-only and never deployed.

## Free deployment (Cloudflare, no credit card)

Everything runs on Cloudflare's free plan: the signaling Worker + Durable
Object, and the website as a static-assets Worker.

### First time
1. **Account & login.** Create a free Cloudflare account, then:
   `npx wrangler login` (opens the browser once).
2. **Deploy signaling:** `npm run deploy:signal`. Wrangler prints its URL,
   e.g. `https://together-signal.<your-subdomain>.workers.dev`.
3. **Point the website at it:** put that URL in `web/.env.production` as
   `VITE_SIGNAL_URL=wss://together-signal.<your-subdomain>.workers.dev`
   (note `wss://`).
4. **Deploy the website:** `npm run deploy:web`. It prints the site URL, e.g.
   `https://together.<your-subdomain>.workers.dev`.
5. **Lock signaling to your site:**
   `cd worker && npx wrangler secret put ALLOWED_ORIGINS` and enter the site URL.
6. **(Optional) TURN relay:** see the TURN section above; set the values with
   `npx wrangler secret put TURN_KEY_ID` etc. in `worker/`. Then check it with
   `?relay=1` (the footer should say "Relayed via TURN").
7. **Smoke-test the live site** (wait a minute after a deploy: twice, the very
   first page load right after deploying didn't finish, then worked on retry):
   `PROD_URL=https://together.<your-subdomain>.workers.dev npx playwright test production --project=chromium`

### Later updates
`npm run deploy:web` for website changes, `npm run deploy:signal` for Worker
changes. Secrets stay set.

### Free-tier limits (checked December 2026)
| Piece | Free allowance | What that means here |
| --- | --- | --- |
| Website (static assets) | Requests are free and unlimited; 20,000 files, 25 MiB per file | The site is ~15 files |
| Signaling Worker | 100,000 requests/day | One request per room join |
| Durable Objects | 100,000 requests/day, 13,000 GB-s/day, 5 GB SQLite storage; incoming WebSocket messages count 20:1 | A 2-hour movie night is roughly 30 counted requests |
| TURN relay | ExpressTURN free: 1,000 GB/month, no card (Cloudflare's needs a payment method) | Only used when a direct connection is impossible |

If a daily limit is ever hit, new operations fail until 00:00 UTC; there's no
surprise bill on the free plan.

### Other free static hosts
The website is plain static files (`npm run build` → `web/dist`), and the room
code lives in the URL hash, so any static host works: GitHub Pages, Netlify,
Vercel. Set `VITE_SIGNAL_URL` before building and add the new site to
`ALLOWED_ORIGINS`. Serve it from the **root of a domain** (e.g.
`user.github.io` or a custom domain): `index.html` and `styles.css` link to
`/fonts/...` and `/icon.svg` with root paths. For a sub-path such as a GitHub
Pages project site (`user.github.io/together/`), set Vite's `base` option and
change those links to relative ones.
