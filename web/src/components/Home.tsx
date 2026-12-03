import { useState, type FormEvent } from "react";
import { CODE_LENGTH, isValidRoomCode, normalizeRoomCode } from "../lib/roomCode";
import { Doodle, Scribble } from "./Doodles";
import { RelaySettings } from "./RelaySettings";

interface Props {
  invitedCode: string | null;
  onCreate(): void;
  onJoin(code: string): void;
}

export function Home({ invitedCode, onCreate, onJoin }: Props) {
  const [input, setInput] = useState(invitedCode ?? "");
  const code = normalizeRoomCode(input);
  const valid = isValidRoomCode(code);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) onJoin(code);
  };

  return (
    <main className="home">
      <Doodle name="popcorn" className="d-popcorn" />
      <Doodle name="star" className="d-star" />
      <Doodle name="clapper" className="d-clapper" />
      <Doodle name="notes" className="d-notes" />
      <Doodle name="plane" className="d-plane" />
      <Doodle name="heart" className="d-heart" />
      <header className="hero">
        <h1 className="brand">Together</h1>
        <Scribble />
        <p className="tagline">Movie night, even from far away.</p>
      </header>

      <section className="card home-card">
        {invitedCode ? (
          <p className="invite">You've been invited to a room.</p>
        ) : (
          <>
            <button className="btn btn-primary btn-lg" onClick={onCreate}>
              Create a room
            </button>
            <div className="divider">
              <span>or join your partner</span>
            </div>
          </>
        )}

        <form className="join-form" onSubmit={submit}>
          <input
            className="code-input"
            aria-label="Room code"
            placeholder="e.g. K7Q2MX"
            value={input}
            maxLength={CODE_LENGTH + 2}
            autoComplete="off"
            spellCheck={false}
            autoFocus={!!invitedCode}
            onChange={(e) => setInput(e.target.value)}
          />
          <button className={`btn ${invitedCode ? "btn-primary" : ""}`} type="submit" disabled={!valid}>
            Join
          </button>
        </form>
        {input && !valid && code.length >= CODE_LENGTH && (
          <p className="hint">Codes are 6 letters/numbers and never use 0, O, 1, I or L.</p>
        )}

        {!invitedCode && (
          <ol className="steps" aria-label="How it works">
            <li>
              <span className="step-num">1</span> Create a room
            </li>
            <li>
              <span className="step-num">2</span> Send the code to your partner
            </li>
            <li>
              <span className="step-num">3</span> Pick a movie, and press play together
            </li>
          </ol>
        )}
      </section>

      <p className="footnote">
        No accounts. Video and voice go straight between your two browsers, never through a server.
      </p>
      <div className="home-extra">
        <RelaySettings />
      </div>
    </main>
  );
}
