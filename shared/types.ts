// Types shared by the server and the React client.

export interface AppConfig {
  /** GitHub "releases/latest" API URL that lists the yt-dlp assets. */
  github_api_url: string;
  /** Asset file name to download from the release, e.g. "yt-dlp.exe". */
  asset_name: string;
  /** Folder the yt-dlp executable is saved to and looked up in first. */
  ytdlp_dir: string;
  /** Check for a yt-dlp update when the server starts. */
  auto_update: boolean;
  /** Folder downloads are saved to. */
  output_dir: string;
}

export type Mode = "video" | "audio";

export const RESOLUTIONS = ["best", "2160p", "1440p", "1080p", "720p", "480p", "360p", "240p", "144p"] as const;
export const VIDEO_FORMATS = ["mp4", "mkv", "webm", "avi"] as const;
export const AUDIO_FORMATS = ["mp3", "m4a", "flac", "wav", "ogg", "opus"] as const;

export type VideoFormat = (typeof VIDEO_FORMATS)[number];
export type AudioFormat = (typeof AUDIO_FORMATS)[number];

export interface DownloadRequest {
  url: string;
  mode: Mode;
  /** "best" or "<height>p". */
  resolution: string;
  format: VideoFormat;
  audioFormat: AudioFormat;
}

export interface VideoInfo {
  title: string;
  uploader: string;
  duration: string;
  /** Available heights, highest first, e.g. ["1080p", "720p"]. */
  resolutions: string[];
}

export type LogTag = "" | "ok" | "err" | "warn" | "info" | "dim";
export type Tone = "muted" | "ok" | "err" | "warn";

export type DownloadState = "idle" | "running" | "done" | "stopped" | "error";

export type Role = "guest" | "admin";

export interface SessionInfo {
  role: Role;
  username?: string;
}

/** A finished download the browser can fetch. */
export interface DownloadedFile {
  name: string;
  url: string;
  size: number;
  /** When the server deletes it (epoch ms), or null if it is kept (admin "Save to" folder). */
  expiresAt: number | null;
}

export interface ToolStatus {
  ytdlp: { found: boolean; path?: string; version?: string; error?: string };
  ffmpeg: { found: boolean; version?: string };
}

/** Messages pushed from the server over Server-Sent Events. */
export type ServerEvent =
  | { type: "log"; text: string; tag: LogTag }
  | { type: "progress"; pct: number; speed: string | null; eta: string | null }
  | { type: "download-state"; state: DownloadState }
  | { type: "update-state"; running: boolean }
  | { type: "update-progress"; pct: number | null; label: string }
  | { type: "ytdlp-label"; text: string; tone: Tone }
  | { type: "file"; file: DownloadedFile }
  | {
      type: "snapshot";
      role: Role;
      download: DownloadState;
      progress: { pct: number; speed: string | null; eta: string | null } | null;
      file: DownloadedFile | null;
      /** Recent log lines of this user's current job, so a reconnect does not lose them. */
      log: { text: string; tag: LogTag }[];
      updating: boolean;
    };
