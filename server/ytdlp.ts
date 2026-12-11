import { execFile } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  AUDIO_FORMATS,
  RESOLUTIONS,
  VIDEO_FORMATS,
  type AppConfig,
  type DownloadRequest,
  type LogTag,
  type ToolStatus,
  type VideoInfo,
} from "../shared/types.js";
import { APP_DIR } from "./config.js";

const isWin = process.platform === "win32";

/** Environment for child processes: force UTF-8 so titles in other scripts survive the pipe. */
export const childEnv = { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" };

/** yt-dlp otherwise writes stderr in the Windows ANSI code page when piped. */
export const ENCODING_ARGS = ["--encoding", "utf-8"];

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

export interface BuildOptions {
  /** Guests: single videos only, a size cap, and no generic (any-URL) extractor. */
  guest: boolean;
  maxFilesize?: string;
}

/** Extra arguments for guests. The generic extractor would fetch any URL, including internal ones. */
export function guestArgs(maxFilesize?: string): string[] {
  const args = ["--no-playlist", "--use-extractors", "default,-generic"];
  if (maxFilesize) args.push("--max-filesize", maxFilesize);
  return args;
}

/** yt-dlp arguments for a download (without the executable). */
export function buildArgs(req: DownloadRequest, outputDir: string, opts: BuildOptions = { guest: false }): string[] {
  // .150B caps the title at 150 bytes so long titles can't exceed file name limits.
  const out = path.join(outputDir, "%(title).150B.%(ext)s");
  const args = [...ENCODING_ARGS, "--newline", "--no-mtime", "-o", out];
  if (opts.guest) args.push(...guestArgs(opts.maxFilesize));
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
  const data = JSON.parse(json) as Record<string, unknown> | null;
  // With the generic extractor disabled, yt-dlp prints "null" for sites it does not support.
  if (!data || typeof data !== "object") throw new Error("This site is not supported.");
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

// ─── Blocking internal addresses (for guests) ─────────────────────────────────

const privateRanges = new net.BlockList();
for (const [addr, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) privateRanges.addSubnet(addr, bits, "ipv4");
// Note: no ::ffff:0:0/96 rule here — BlockList would apply it to every IPv4 address.
// IPv4-mapped IPv6 addresses are unwrapped below and checked as IPv4.
for (const [addr, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96]] as const) {
  privateRanges.addSubnet(addr, bits, "ipv6");
}

export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPrivateAddress(mapped[1]);
  const family = net.isIP(ip);
  if (!family) return false;
  return privateRanges.check(ip, family === 4 ? "ipv4" : "ipv6");
}

/** Reject URLs whose host is, or resolves to, a loopback/private/link-local address. */
export async function checkPublicUrl(url: string): Promise<string | null> {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return "That address is not allowed.";
  }
  if (net.isIP(host)) return isPrivateAddress(host) ? "That address is not allowed." : null;
  try {
    const addrs = await dns.lookup(host, { all: true });
    if (addrs.some((a) => isPrivateAddress(a.address))) return "That address is not allowed.";
  } catch {
    return "Could not resolve that host name.";
  }
  return null;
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

export async function fetchInfo(exe: string, url: string, guest: boolean): Promise<VideoInfo & { entries?: number }> {
  const extra = guest ? ["--use-extractors", "default,-generic"] : [];
  const r = await run(exe, [...ENCODING_ARGS, ...extra, "--flat-playlist", "-J", "--", url], 60_000);
  if (r.code !== 0) throw new Error(summarizeError(r.stderr) || `yt-dlp exited with code ${r.code}`);
  return parseInfo(r.stdout);
}

export function makeLineSplitter(onLine: (line: string) => void) {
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
