import { webAppName } from "./index.js";

const app = document.querySelector<HTMLDivElement>("#app");
if (app) {
  app.dataset.app = webAppName;
}

if (import.meta.env.VITE_EVAL_MODE === "true") {
  void import("./evalHooks/index.js")
    .then((module) => module.activateEvalHooks())
    .catch((error: unknown) => {
      console.warn("[mirro] failed to load eval hooks", error);
    });
}
