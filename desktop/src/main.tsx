import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./index.css";

if ("__TAURI_INTERNALS__" in window) {
  document.documentElement.classList.add("is-tauri");
}
{
  const ua = navigator.userAgent;
  const os = /Mac/.test(ua) ? "is-mac" : /Win/.test(ua) ? "is-windows" : "is-linux";
  document.documentElement.classList.add(os);
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
