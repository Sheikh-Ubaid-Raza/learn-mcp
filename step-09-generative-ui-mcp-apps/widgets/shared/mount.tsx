import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";
import styles from "./theme.css";

/** Adds the shared stylesheet once, then mounts the React tree. */
export function mount(node: ReactNode): void {
  const style = document.createElement("style");
  style.textContent = styles;
  document.head.appendChild(style);

  const root = document.getElementById("root");
  if (!root) {
    throw new Error("Widget root element is missing.");
  }
  createRoot(root).render(node);
}
