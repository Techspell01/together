import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./styles.css";

// No <StrictMode>: it deliberately double-runs effects in development, which
// would open two signaling sockets and look like a partner joining/leaving.
createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);

// Installable app + instant reopen. Production only: in development a service
// worker would serve stale files and fight with hot reloading.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      /* not fatal: the app works without it */
    });
  });
}
