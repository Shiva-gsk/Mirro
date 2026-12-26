import { createRoot } from "react-dom/client";
import "./styles.css";
import { App } from "./App.js";
import { webAppName } from "./index.js";

const container = document.querySelector<HTMLDivElement>("#app");
if (container) {
  container.dataset.app = webAppName;
  createRoot(container).render(<App />);
}

if (import.meta.env.VITE_EVAL_MODE === "true") {
  void import("./evalHooks/index.js")
    .then((module) => module.activateEvalHooks())
    .catch((error: unknown) => {
      console.warn("[mirro] failed to load eval hooks", error);
    });
}
