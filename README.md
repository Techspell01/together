# Together

A free, peer-to-peer watch-together app for couples. Two people join with a
6-character room code, then watch in sync, see each other on webcam and talk.
No accounts, no uploads, nothing stored.

> **Status: Phase 1 of 6.** Rooms, peer-to-peer connection and a DataChannel
> ping work. The video player, webcams, screen share and deployment come next.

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
| `worker/src/index.ts` | Signaling Worker + `Room` Durable Object |
| `e2e/` | Playwright tests that simulate two (or three) people |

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
npm run test:e2e                       # headless: Chromium + your installed Edge
SLOWMO=300 npx playwright test --headed   # watch it happen (PowerShell: $env:SLOWMO=300 first)
npx playwright test --ui               # step through tests interactively
```

## Known limitations (so far)
- **No TURN relay yet (Phase 5).** On very strict networks (some college,
  office or mobile networks) a direct connection is impossible and the app
  shows a "couldn't reach each other" message.
- **Firefox isn't in the automated tests.** Playwright's patched Firefox build
  gathers no ICE candidates on the dev machine, so it gets checked by hand in
  real Firefox.
- **Room codes** have ~887 million combinations. That's plenty for a private
  room, and a stranger can at most take the empty second seat, but guess
  rate-limiting comes in Phase 5.
- `npm audit` flags `ws` inside miniflare, wrangler's local simulator. It's
  dev-only and never deployed.

## Free deployment
Coming in Phase 6 (Cloudflare Pages + Workers free tier, no credit card).
