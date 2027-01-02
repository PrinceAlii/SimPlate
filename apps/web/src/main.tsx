import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { registerShell } from "./offline/shell";
import { createServices } from "./services";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing root element");

// Registered once, before the first render, so the update state outlives every screen.
const shell = registerShell();

createRoot(root).render(
  <StrictMode>
    <App load={() => createServices()} shell={shell} />
  </StrictMode>,
);
