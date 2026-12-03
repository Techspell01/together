import { Component, type ReactNode } from "react";

/**
 * If a bug crashes the UI, show a calm message with a way out instead of a
 * blank page. (React only lets class components catch render errors.)
 * Reloading is safe: the tab rejoins its room automatically.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("[together] UI crashed", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="home">
        <section className="card home-card" role="alert">
          <h1 className="brand brand-sm">Together</h1>
          <p>Something went wrong on this page.</p>
          <p className="hint">Reloading brings you back to your room, and your partner stays connected meanwhile.</p>
          <button className="btn btn-primary" onClick={() => location.reload()}>
            Reload
          </button>
        </section>
      </main>
    );
  }
}
