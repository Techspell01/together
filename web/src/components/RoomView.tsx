import { useEffect, useState } from "react";
import type { RouteKind } from "../lib/peer";
import type { RoomConnection, RoomSnapshot } from "../lib/room";
import type { RoomError } from "../lib/signaling";
import { useRoom } from "../lib/useRoom";
import { Player } from "./Player";

interface Props {
  room: RoomConnection;
  onLeave(): void;
}

const ERROR_TEXT: Record<RoomError, string> = {
  taken: "Couldn't find a free room code. Please try again.",
  "not-found": "There's no room with that code. Double-check it with your partner (rooms expire after a day unused).",
  full: "That room already has two people in it.",
  "bad-request": "That link looks broken. Ask your partner to send it again.",
  unreachable: "Can't reach the connection server. Check your internet and try again.",
};

const ROUTE_TEXT: Record<RouteKind, string> = {
  host: "Direct (same network)",
  srflx: "Direct (peer-to-peer over the internet)",
  prflx: "Direct (peer-to-peer over the internet)",
  relay: "Relayed via TURN (still end-to-end encrypted)",
};

function statusText(s: RoomSnapshot): string {
  switch (s.status) {
    case "connecting":
      return "Opening the room…";
    case "waiting":
      return s.partnerLeft ? "Your partner left. Waiting for them to come back…" : "Waiting for your partner to join…";
    case "linking":
      return "Partner found. Connecting directly…";
    case "connected":
      return "Connected to your partner";
    case "failed":
      return "You're both here, but your browsers couldn't reach each other directly.";
    case "error":
      return s.error ? ERROR_TEXT[s.error] : "Something went wrong.";
  }
}

export function RoomView({ room, onLeave }: Props) {
  const s = useRoom(room);
  const [copied, setCopied] = useState(false);
  const inviteLink = `${location.origin}${location.pathname}#${s.code}`;
  const inRoom = s.status !== "connecting" && s.status !== "error";

  // Put the code in the address bar once the room really exists, so a refresh
  // (or copying the URL) brings you back here.
  useEffect(() => {
    if (inRoom && location.hash !== `#${s.code}`) history.replaceState(null, "", `#${s.code}`);
  }, [inRoom, s.code]);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      prompt("Copy this link and send it to your partner:", inviteLink); // clipboard needs HTTPS
    }
  };

  const header = (
    <header className="topbar">
      <span className="brand brand-sm">Together</span>
      {s.status !== "error" && (
        <span className="code-chip">
          Room{" "}
          <b data-testid="room-code" data-code={s.code}>
            {s.code}
          </b>
        </span>
      )}
      <p className={`status status-${s.status}`} data-testid="room-status" data-status={s.status}>
        <span className="dot" aria-hidden />
        {statusText(s)}
      </p>
      {s.signaling === "reconnecting" && <span className="badge badge-warn">Reconnecting…</span>}
      <span className="spacer" />
      {s.status === "connected" && (
        <button className="btn" onClick={() => room.sendNudge()}>
          Send a heart ❤
        </button>
      )}
      <button className="btn btn-ghost" onClick={onLeave}>
        {s.status === "error" ? "Back" : "Leave"}
      </button>
    </header>
  );

  return (
    <main className="room">
      {header}

      {inRoom && s.status !== "connected" && (
        <section className="invite-strip">
          <span>
            Send this to your partner: <b className="invite-code">{s.code}</b>
          </span>
          <button className="btn" onClick={copyLink}>
            {copied ? "Link copied ✓" : "Copy invite link"}
          </button>
          {s.status === "failed" && (
            <p className="hint">
              Your browsers couldn't reach each other directly. This happens on strict networks (some college,
              office or mobile networks). A relay fallback arrives in Phase 5; for now try another network, such as
              a phone hotspot.
            </p>
          )}
        </section>
      )}

      {inRoom ? (
        <Player engine={room.sync} call={room.call} screen={room.screen} />
      ) : (
        s.status === "error" && (
          <section className="card room-card">
            <p className="hint">Check the code, or create a new room from the start page.</p>
          </section>
        )
      )}

      {s.status === "connected" && (
        <footer className="netstats">
          <span>
            Round trip <b data-testid="rtt">{s.rttMs === undefined ? "measuring…" : `${s.rttMs} ms`}</b>
          </span>
          <span>
            Route <b data-testid="route">{s.route ? ROUTE_TEXT[s.route] : "checking…"}</b>
          </span>
          {s.movieStats && s.movieStats.width > 0 && (
            <span data-testid="movie-stats">
              Movie {s.movieStats.direction === "out" ? "sending" : "receiving"}{" "}
              <b>
                {s.movieStats.width}×{s.movieStats.height} · {s.movieStats.fps} fps ·{" "}
                {(s.movieStats.kbps / 1000).toFixed(1)} Mbps
              </b>
              {s.movieStats.limitedBy && s.movieStats.limitedBy !== "none" && (
                <span className="limited">
                  {" "}
                  · limited by {s.movieStats.limitedBy === "cpu" ? "CPU (this computer is busy)" : "network speed"}
                </span>
              )}
            </span>
          )}
        </footer>
      )}

      {/* `key` restarts the float-up animation for every heart received. */}
      {s.nudges > 0 && (
        <div key={s.nudges} className="nudge" data-testid="nudge" aria-live="polite">
          ❤
        </div>
      )}
    </main>
  );
}
