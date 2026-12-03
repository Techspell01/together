import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

// No <StrictMode>: it deliberately double-runs effects in development, which
// would open two signaling sockets and look like a partner joining/leaving.
createRoot(document.getElementById("root")!).render(<App />);
