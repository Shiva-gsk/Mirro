export function getApiBase(): string {
  return typeof import.meta.env.VITE_API_BASE === "string"
    ? import.meta.env.VITE_API_BASE
    : "";
}

export function getWsUrl(): string {
  if (typeof import.meta.env.VITE_WS_URL === "string" && import.meta.env.VITE_WS_URL.length > 0) {
    return import.meta.env.VITE_WS_URL;
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/realtime`;
}

const SESSION_TOKEN_KEY = "mirro:token";

export function getStoredToken(): string | null {
  return sessionStorage.getItem(SESSION_TOKEN_KEY) ?? localStorage.getItem(SESSION_TOKEN_KEY);
}

export function setStoredToken(token: string, persist = true): void {
  sessionStorage.setItem(SESSION_TOKEN_KEY, token);
  if (persist) {
    localStorage.setItem(SESSION_TOKEN_KEY, token);
  }
}

export function clearStoredToken(): void {
  sessionStorage.removeItem(SESSION_TOKEN_KEY);
  localStorage.removeItem(SESSION_TOKEN_KEY);
}

export function intakeBoardTokenFromUrl(): string | null {
  const url = new URL(window.location.href);
  let token = url.searchParams.get("token");
  if (token) {
    url.searchParams.delete("token");
  } else if (url.hash.includes("token=")) {
    const hashParams = new URLSearchParams(url.hash.slice(1));
    token = hashParams.get("token");
    if (token) {
      hashParams.delete("token");
      url.hash = hashParams.toString() ? `#${hashParams.toString()}` : "";
    }
  }
  if (token) {
    sessionStorage.setItem(SESSION_TOKEN_KEY, token);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    return token;
  }
  return getStoredToken();
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
  tokenOverride?: string | null,
): Promise<T> {
  const token = tokenOverride ?? getStoredToken();
  const headers = new Headers(init.headers);
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const response = await fetch(`${getApiBase()}${path}`, {
    ...init,
    headers,
  });
  if (response.status === 204) {
    return undefined as T;
  }
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: { message?: string };
  };
  if (!response.ok) {
    throw new Error(data.error?.message ?? `Request failed (${response.status})`);
  }
  return data;
}
