import { useEffect, useState } from "react";
import type { LinkInfo } from "./Player";
import type { RouteKind } from "../lib/peer";
import type { RoomConnection, RoomSnapshot } from "../lib/room";
import type { RoomError } from "../lib/signaling";
import { useRoom } from "../lib/useRoom";
import { Player } from "./Player";
import { HeartIcon } from "./icons";
import { openRelaySettings, RelaySettings } from "./RelaySettings";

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
  busy: "Too many attempts from your network. Wait a minute, then try again.",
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
      return s.attempt > 1 ? `Still connecting… (attempt ${s.attempt})` : "Partner found. Connecting directly…";
    case "connected":
      return s.unstable ? "Connection to your partner is unstable…" : "Connected to your partner";
    case "failed":
      return "You're both here, but your browsers can't reach each other.";
    case "error":
      return s.error ? ERROR_TEXT[s.error] : "Something went wrong.";
  }
}

/** What to tell people when no network path works, depending on what we tried. */
function failedHelp(s: RoomSnapshot): string {
  if (s.relayOnly && !s.turn) {
    return "You opened the room with ?relay=1 (relay-only test mode), but no relay (TURN) server is set up, so this can't connect. Remove ?relay=1 from the address, or configure TURN (see the README).";
  }
  if (s.relayIssue === "quota") {
    return s.ownRelay
      ? "Your own relay is out of free data for this month (or full). Check its dashboard, or remove it below to use the shared relay."
      : "The shared free relay has used up its data for this month (or is full). Add your own free relay: it takes two minutes and needs no card.";
  }
  if (s.relayIssue === "auth") {
    return s.ownRelay
      ? "Your own relay rejected the username or password. Check them under 'Use your own relay' below."
      : "The shared relay isn't accepting connections right now. Add your own free relay: it takes two minutes and needs no card.";
  }
  if (s.turn) {
    return "Even the relay couldn't get through, so one of your networks blocks it (some strict office or college networks do). Try another network, such as a phone hotspot, or add your own relay. We'll keep trying in the background.";
  }
  return "Your networks block direct connections, and no relay is available to fall back on. Add your own free relay (two minutes, no card), or try another network such as a phone hotspot.";
}

export function RoomView({ room, onLeave }: Props) {
  const s = useRoom(room);
  const [copied, setCopied] = useState(false);
  const [heartsSent, setHeartsSent] = useState(0);
  const sendHeart = () => {
    if (room.sendNudge()) setHeartsSent((n) => n + 1);
  };
  const inviteLink = `${location.origin}${location.pathname}#${s.code}`;
  const inRoom = s.status !== "connecting" && s.status !== "error";

  // Put the code in the address bar once the room really exists, so a refresh
  // (or copying the URL) brings you back here.
  useEffect(() => {
    if (inRoom && location.hash !== `#${s.code}`) history.replaceState(null, "", `#${s.code}`);
  }, [inRoom, s.code]);

  // Phones (and some desktops) have a native share sheet: WhatsApp, Messages...
  const canShare = typeof navigator.share === "function";
  const shareLink = () => {
    navigator
      .share({ title: "Watch with me on Together", text: `Join my room: ${s.code}`, url: inviteLink })
      .catch(() => {
        /* the user closed the share sheet */
      });
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      prompt("Copy this link and send it to your partner:", inviteLink); // clipboard needs HTTPS
    }
  };

  const link: LinkInfo | undefined =
    s.status === "linking" || s.status === "failed"
      ? {
          failed: s.status === "failed",
          attempt: s.attempt,
          help: failedHelp(s),
          onRetry: () => room.retry(),
          onAddRelay: s.relayOnly && !s.turn ? undefined : openRelaySettings,
        }
      : undefined;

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
      <p
        className={`status status-${s.status} ${s.unstable ? "status-unstable" : ""}`}
        data-testid="room-status"
        data-status={s.status}
        data-unstable={s.unstable}
      >
        <span className="dot" aria-hidden />
        {statusText(s)}
      </p>
      {s.signaling === "reconnecting" && <span className="badge badge-warn">Reconnecting…</span>}
      <span className="spacer" />
      {s.status === "connected" && (
        <button className="btn" onClick={sendHeart}>
          <HeartIcon /> Send a heart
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
            Send this to your partner:{" "}
            <b className="invite-code" aria-label={s.code}>
              {/* Each letter animates in after the previous one, like handwriting. */}
              {s.code.split("").map((ch, i) => (
                <span key={`${s.code}-${i}`} style={{ "--i": i } as React.CSSProperties} aria-hidden>
                  {ch}
                </span>
              ))}
            </b>
          </span>
          <button className="btn" onClick={copyLink}>
            {copied ? "Link copied ✓" : "Copy invite link"}
          </button>
          {canShare && (
            <button className="btn btn-primary" onClick={shareLink}>
              Share invite
            </button>
          )}
          {s.status === "failed" && <p className="hint" data-testid="failed-help">{failedHelp(s)}</p>}
        </section>
      )}

      {inRoom ? (
        <Player
          engine={room.sync}
          call={room.call}
          screen={room.screen}
          link={link}
          hearts={{ received: s.nudges, sent: heartsSent, send: sendHeart }}
          relayed={s.route === "relay"}
        />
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

      {inRoom && <ConnectionDetails room={room} />}
      {inRoom && (
        <RelaySettings onChange={() => room.refreshRelaySettings(s.status === "failed" || s.status === "linking")} />
      )}

    </main>
  );
}

/**
 * Troubleshooting panel: a plain-text snapshot of both connection layers that
 * the user can copy and send to whoever helps them. Nothing leaves the
 * device unless they paste it somewhere themselves.
 */
function ConnectionDetails({ room }: { room: RoomConnection }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const load = () => void room.diagnostics().then((t) => alive && setText(t));
    load();
    const id = setInterval(load, 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [open, room]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the text can still be selected by hand */
    }
  };

  return (
    <details className="details" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Connection details (for troubleshooting)</summary>
      <p className="hint">
        Something not working? Copy this on <b>both</b> devices and send it to whoever is helping you. It contains no
        names, IP addresses or anything you watched.
      </p>
      <pre data-testid="diagnostics">{text || "Collecting…"}</pre>
      <button className="btn btn-sm" onClick={copy}>
        {copied ? "Copied ✓" : "Copy details"}
      </button>
    </details>
  );
}
