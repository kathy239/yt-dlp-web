import type { AppConfig, DownloadRequest, ToolStatus, VideoInfo } from "../shared/types";

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `${res.status} ${res.statusText}`);
  return data;
}

export const api = {
  getConfig: () => call<AppConfig>("GET", "/api/config"),
  saveConfig: (cfg: AppConfig) => call<AppConfig>("PUT", "/api/config", cfg),
  status: () => call<ToolStatus>("GET", "/api/status"),
  update: () => call<{ ok: true }>("POST", "/api/update", { silent: false }),
  info: (url: string) => call<VideoInfo & { entries?: number }>("POST", "/api/info", { url }),
  download: (req: DownloadRequest) => call<{ ok: true }>("POST", "/api/download", req),
  stop: () => call<{ stopped: boolean }>("POST", "/api/stop"),
};

export const DEFAULT_API_URL = "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest";
