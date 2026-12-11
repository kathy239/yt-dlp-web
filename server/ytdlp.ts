import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  AUDIO_FORMATS,
  RESOLUTIONS,
  VIDEO_FORMATS,
  type AppConfig,
  type DownloadRequest,
  type DownloadState,
  type LogTag,
  type ToolStatus,
  type VideoInfo,
} from "../shared/types.js";
import { APP_DIR } from "./config.js";
import { broadcast, log } from "./events.js";

const isWin = process.platform === "win32";

/** Environment for child processes: force UTF-8 so titles in other scripts survive the pipe. */
const childEnv = { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" };

/** yt-dlp otherwise writes stderr in the Windows ANSI code page when piped. */
const ENCODING_ARGS = ["--encoding", "utf-8"];

// ─── Pure helpers (unit tested) ───────────────────────────────────────────────

/** Check a download request from the browser. Returns an error message or null. */
export function validateDownloadRequest(body: unknown): { req?: DownloadRequest; error?: string } {
  if (typeof body !== "object" || body === null) return { error: "Invalid request." };
  const b = body as Record<string, unknown>;
  const urlError = validateUrl(b.url);
  if (urlError) return { error: urlError };
  if (b.mode !== "video" && b.mode !== "audio") return { error: "Mode must be video or audio." };
  const res = String(b.resolution ?? "best");
  if (!(RESOLUTIONS as readonly string[]).includes(res) && !/^\d{2,4}p$/.test(res)) {
    return { error: "Unknown resolution." };
  }
  if (!(VIDEO_FORMATS as readonly unknown[]).includes(b.format)) return { error: "Unknown video format." };
  if (!(AUDIO_FORMATS as readonly unknown[]).includes(b.audioFormat)) return { error: "Unknown audio format." };
  return {
    req: {
      url: (b.url as string).trim(),
      mode: b.mode,
      resolution: res,
      format: b.format as DownloadRequest["format"],
      audioFormat: b.audioFormat as DownloadRequest["audioFormat"],
    },
  };
}

/** Only http(s) URLs are accepted, so the value can never be read as a yt-dlp option. */
export function validateUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return "Please enter a video URL.";
  try {
    const u = new URL(value.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return "URL must start with http:// or https://.";
  } catch {
    return "That doesn't look like a valid URL.";
  }
  return null;
}

/** yt-dlp arguments for a download (without the executable). */
export function buildArgs(req: DownloadRequest, outputDir: string): string[] {
  const out = path.join(outputDir, "%(title)s.%(ext)s");
  const args = [...ENCODING_ARGS, "--newline", "-o", out];
  if (req.mode === "audio") {
    args.push("-x", "--audio-format", req.audioFormat, "--audio-quality", "0");
  } else {
    const fmt = req.format;
    let sel: string;
    if (req.resolution === "best") {
      sel = `bestvideo[ext=${fmt}]+bestaudio[ext=m4a]/bestvideo+bestaudio/best`;
    } else {
      const h = req.resolution.replace("p", "");
      sel =
        `bestvideo[height<=${h}][ext=${fmt}]+bestaudio[ext=m4a]/` +
        `bestvideo[height<=${h}]+bestaudio/best[height<=${h}]/best`;
    }
    args.push("-f", sel, "--merge-output-format", fmt);
  }
  // "--" ends option parsing: whatever follows is always treated as a URL.
  args.push("--", req.url);
  return args;
}

export function parseProgress(line: string): { pct: number | null; speed: string | null; eta: string | null } {
  const pct = /(\d+(?:\.\d+)?)%/.exec(line);
  const speed = /at\s+([\d.]+\s*\S+\/s)/.exec(line);
  const eta = /ETA\s+(\S+)/.exec(line);
  return {
    pct: pct ? parseFloat(pct[1]) : null,
    speed: speed ? speed[1].trim() : null,
    eta: eta && eta[1] !== "Unknown" ? eta[1] : null,
  };
}

export function classifyLine(line: string): LogTag {
  const l = line.toLowerCase();
  if (l.includes("error") || l.includes("failed")) return "err";
  if (l.includes("warning")) return "warn";
  if (l.includes("[download]") && l.includes("%")) return "ok";
  if (l.includes("[ffmpeg]") || l.includes("[merger]") || l.includes("[extractaudio]")) return "info";
  return "";
}

export function parseInfo(json: string): VideoInfo & { entries?: number } {
  const data = JSON.parse(json) as Record<string, unknown>;
  const formats = Array.isArray(data.formats) ? (data.formats as { height?: unknown }[]) : [];
  const heights = new Set<number>();
  for (const f of formats) if (typeof f.height === "number" && f.height > 0) heights.add(f.height);
  return {
    title: String(data.title ?? "Unknown"),
    uploader: String(data.uploader ?? data.channel ?? "Unknown"),
    duration: String(data.duration_string ?? "?"),
    resolutions: [...heights].sort((a, b) => b - a).map((h) => `${h}p`),
    entries: Array.isArray(data.entries) ? data.entries.length : undefined,
  };
}

/** Prefer yt-dlp's ERROR lines (they come last, after retries and warnings). */
export function summarizeError(stderr: string): string {
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const errors = lines.filter((l) => l.startsWith("ERROR"));
  const text = (errors.length ? errors : lines.slice(-5)).join("\n");
  return text.length > 800 ? text.slice(0, 800) + "…" : text;
}

/** Quote an argument for display in the log only (nothing is run through a shell). */
export function displayArg(a: string): string {
  return /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a;
}

// ─── Locating tools ───────────────────────────────────────────────────────────

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function searchPath(names: string[]): string | null {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const n of names) {
      const p = path.join(dir, n);
      if (isFile(p)) return p;
    }
  }
  return null;
}

/** Configured folder first, then the app folder, then PATH. */
export function findYtdlp(cfg: AppConfig): string | null {
  for (const dir of [cfg.ytdlp_dir, APP_DIR]) {
    const p = path.join(dir, cfg.asset_name);
    if (isFile(p)) return p;
  }
  return searchPath(isWin ? [cfg.asset_name, "yt-dlp.exe"] : [cfg.asset_name, "yt-dlp"]);
}

function findFfmpeg(cfg: AppConfig): string | null {
  const name = isWin ? "ffmpeg.exe" : "ffmpeg";
  const local = path.join(cfg.ytdlp_dir, name);
  return isFile(local) ? local : searchPath([name]);
}

export function run(
  exe: string,
  args: string[],
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      exe,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: childEnv, encoding: "utf8" },
      (err, stdout, stderr) => {
        if (err && typeof err.code !== "number") return reject(err);
        resolve({ code: err ? (err.code as number) : 0, stdout, stderr });
      },
    );
  });
}

export async function getVersion(exe: string): Promise<string> {
  const r = await run(exe, ["--version"], 15_000);
  return r.stdout.trim() || "unknown";
}

export async function toolStatus(cfg: AppConfig): Promise<ToolStatus> {
  const status: ToolStatus = { ytdlp: { found: false }, ffmpeg: { found: false } };
  const exe = findYtdlp(cfg);
  if (exe) {
    status.ytdlp = { found: true, path: exe };
    try {
      status.ytdlp.version = await getVersion(exe);
    } catch (e) {
      status.ytdlp.error = (e as Error).message;
    }
  }
  const ff = findFfmpeg(cfg);
  if (ff) {
    status.ffmpeg.found = true;
    try {
      const r = await run(ff, ["-version"], 10_000);
      status.ffmpeg.version = /ffmpeg version (\S+)/.exec(r.stdout)?.[1];
    } catch {
      // Found but would not run: still report the path as found.
    }
  }
  return status;
}

export async function fetchInfo(exe: string, url: string): Promise<VideoInfo & { entries?: number }> {
  const r = await run(exe, [...ENCODING_ARGS, "--flat-playlist", "-J", "--", url], 60_000);
  if (r.code !== 0) throw new Error(summarizeError(r.stderr) || `yt-dlp exited with code ${r.code}`);
  return parseInfo(r.stdout);
}

// ─── The running download ─────────────────────────────────────────────────────

let proc: ChildProcess | null = null;
let stopRequested = false;
let state: DownloadState = "idle";

export const downloadState = () => state;
export const isDownloading = () => proc !== null;

function setState(s: DownloadState) {
  state = s;
  broadcast({ type: "download-state", state: s });
}

export function startDownload(exe: string, req: DownloadRequest, outputDir: string): void {
  const args = buildArgs(req, outputDir);
  fs.mkdirSync(outputDir, { recursive: true });

  log("── Starting download ──", "info");
  log("$ " + [exe, ...args].map(displayArg).join(" "), "dim");

  stopRequested = false;
  const child = spawn(exe, args, { windowsHide: true, env: childEnv });
  proc = child;
  setState("running");

  const onData = makeLineSplitter((line) => {
    broadcast({ type: "log", text: line, tag: classifyLine(line) });
    if (line.includes("[download]") && line.includes("%")) {
      const p = parseProgress(line);
      if (p.pct !== null) broadcast({ type: "progress", pct: p.pct, speed: p.speed, eta: p.eta });
    }
  });
  child.stdout.setEncoding("utf8").on("data", onData.push);
  child.stderr.setEncoding("utf8").on("data", onData.push);

  child.on("error", (err) => {
    log(`✗ Could not start yt-dlp: ${err.message}`, "err");
  });

  child.on("close", (code) => {
    onData.flush();
    proc = null;
    if (stopRequested) {
      log("⏹ Stopped by user.", "warn");
      setState("stopped");
    } else if (code === 0) {
      log("✓ Download complete!", "ok");
      setState("done");
    } else {
      log(`✗ Exit code ${code}`, "err");
      setState("error");
    }
  });
}

export function stopDownload(): boolean {
  if (!proc || proc.pid === undefined) return false;
  stopRequested = true;
  log("Stopping…", "warn");
  if (isWin) {
    // yt-dlp.exe is a launcher that starts a child process; /T kills the whole tree.
    execFile("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { windowsHide: true }, () => {});
  } else {
    proc.kill("SIGTERM");
  }
  return true;
}

function makeLineSplitter(onLine: (line: string) => void) {
  let buf = "";
  return {
    push: (chunk: string) => {
      buf += chunk;
      const parts = buf.split(/\r\n|\n|\r/);
      buf = parts.pop() ?? "";
      for (const p of parts) if (p.trim()) onLine(p.trimEnd());
    },
    flush: () => {
      if (buf.trim()) onLine(buf.trimEnd());
      buf = "";
    },
  };
}
