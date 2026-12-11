import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./monaco-setup";
import "./connect"; // registers backend event handlers
import { loadUpdateStatus } from "./updates";
import App from "./App";

void loadUpdateStatus();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
