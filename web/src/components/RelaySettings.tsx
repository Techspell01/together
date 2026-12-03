import { useState, type FormEvent } from "react";
import { loadMyRelay, saveMyRelay, testRelay, validateMyRelay, type MyRelay } from "../lib/myRelay";

export const RELAY_SETTINGS_ID = "relay-settings";

/** Open the "Use your own relay" panel and bring it into view. */
export function openRelaySettings(): void {
  const el = document.getElementById(RELAY_SETTINGS_ID) as HTMLDetailsElement | null;
  if (!el) return;
  el.open = true;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
}

const EMPTY: MyRelay = { server: "", username: "", credential: "" };

/**
 * Lets anyone plug in their own free TURN relay, so the app never depends on
 * one shared free quota. Saved only in this browser.
 */
export function RelaySettings({ onChange }: { onChange?(): void }) {
  const [form, setForm] = useState<MyRelay>(() => loadMyRelay() ?? EMPTY);
  const [saved, setSaved] = useState(() => loadMyRelay() !== null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);

  const field = (key: keyof MyRelay) => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }),
  });
  const valid = () => {
    const problem = validateMyRelay(form);
    if (problem) setStatus({ ok: false, text: problem });
    return !problem;
  };

  const test = async () => {
    if (!valid()) return;
    setTesting(true);
    setStatus({ ok: true, text: "Testing… (a few seconds)" });
    const result = await testRelay(form);
    setStatus({ ok: result.ok, text: result.message });
    setTesting(false);
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!valid()) return;
    saveMyRelay({ server: form.server.trim(), username: form.username.trim(), credential: form.credential.trim() });
    setSaved(true);
    setStatus({ ok: true, text: "Saved in this browser. It's used from your next connection." });
    onChange?.();
  };

  const remove = () => {
    saveMyRelay(null);
    setSaved(false);
    setForm(EMPTY);
    setStatus({ ok: true, text: "Removed. Using the shared relay again." });
    onChange?.();
  };

  return (
    <details className="details relay-settings" id={RELAY_SETTINGS_ID}>
      <summary>
        Use your own relay (optional, free){saved && <span className="pill">on</span>}
      </summary>
      <div className="relay-body">
        <p className="hint">
          When your networks block direct connections, video goes through a relay. Together has a shared free one,
          but you can add your own so you never depend on it:
        </p>
        <ol className="relay-steps">
          <li>
            Make a free account at{" "}
            <a href="https://www.expressturn.com" target="_blank" rel="noreferrer">
              expressturn.com
            </a>{" "}
            (no card, 1,000 GB a month).
          </li>
          <li>Copy the server, username and password from its dashboard into the boxes below.</li>
          <li>
            Press <b>Test</b>, then <b>Save</b>.
          </li>
        </ol>
        <form className="relay-form" onSubmit={save}>
          <label>
            Server
            <input {...field("server")} aria-label="Relay server" placeholder="free.expressturn.com:3478" autoComplete="off" spellCheck={false} />
          </label>
          <label>
            Username
            <input {...field("username")} aria-label="Relay username" autoComplete="off" spellCheck={false} />
          </label>
          <label>
            Password
            <input {...field("credential")} aria-label="Relay password" type="password" autoComplete="new-password" />
          </label>
          <div className="relay-actions">
            <button type="button" className="btn btn-sm" onClick={() => void test()} disabled={testing}>
              {testing ? "Testing…" : "Test"}
            </button>
            <button type="submit" className="btn btn-primary btn-sm">
              Save
            </button>
            {saved && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={remove}>
                Remove
              </button>
            )}
          </div>
        </form>
        {status && (
          <p className={`relay-status ${status.ok ? "ok" : "bad"}`} data-testid="relay-status" aria-live="polite">
            {status.text}
          </p>
        )}
        <p className="hint">Stays in this browser only; it's never sent to Together's server.</p>
      </div>
    </details>
  );
}
