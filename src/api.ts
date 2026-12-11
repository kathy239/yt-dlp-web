import type { AppConfig, DownloadRequest, SessionInfo, ToolStatus, VideoInfo } from "../shared/types";

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `${res.status} ${res.statusText}`);
  return data;
}

export const api = {
  session: () => call<SessionInfo>("GET", "/api/session"),
  login: (username: string, password: string) => call<SessionInfo>("POST", "/api/login", { username, password }),
  logout: () => call<SessionInfo>("POST", "/api/logout"),

  info: (url: string) => call<VideoInfo & { entries?: number }>("POST", "/api/info", { url }),
  download: (req: DownloadRequest) => call<{ ok: true }>("POST", "/api/download", req),
  stop: () => call<{ stopped: boolean }>("POST", "/api/stop"),

  // Admin only
  getConfig: () => call<AppConfig>("GET", "/api/config"),
  saveConfig: (cfg: AppConfig) => call<AppConfig>("PUT", "/api/config", cfg),
  status: () => call<ToolStatus>("GET", "/api/status"),
  update: () => call<{ ok: true }>("POST", "/api/update", { silent: false }),
};

let sessionPromise: Promise<SessionInfo> | null = null;

/**
 * Fetch the session once per page load. The first request of a new visitor
 * creates their session cookie, so nothing else (especially the event stream)
 * may run before it, or it would be given a different session.
 */
export function ensureSession(): Promise<SessionInfo> {
  sessionPromise ??= api.session().catch((e) => {
    sessionPromise = null;
    throw e;
  });
  return sessionPromise;
}

export const DEFAULT_API_URL = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest";

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}
