import { useState, type FormEvent } from "react";
import { CODE_LENGTH, isValidRoomCode, normalizeRoomCode } from "../lib/roomCode";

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
      <header className="hero">
        <h1 className="brand">Together</h1>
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
            placeholder="ROOM CODE"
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
      </section>

      <p className="footnote">
        No accounts. Video and voice go straight between your two browsers, never through a server.
      </p>
    </main>
  );
}
