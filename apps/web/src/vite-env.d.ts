/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE?: string;
  readonly VITE_REALTIME_URL?: string;
  readonly VITE_EVAL_MODE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
