import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DownloadedFile, DownloadRequest, DownloadState, LogTag, ServerEvent } from "../shared/types.js";
import { APP_DIR } from "./config.js";
import { env } from "./env.js";
import { sendTo } from "./events.js";
import { buildArgs, childEnv, classifyLine, displayArg, makeLineSplitter, parseProgress } from "./ytdlp.js";

/**
 * One download per user. Each job runs in its own folder under jobs/, so its
 * output can be found reliably and nothing from other users is visible.
 * Guest files stay there and are deleted after JOB_TTL_MINUTES; admin files
 * are moved into the configured "Save to" folder.
 */

export const JOBS_DIR = path.join(APP_DIR, "jobs");
const MAX_LOG = 400;
const isWin = process.platform === "win32";

interface Job {
  id: string;
  owner: string;
  guest: boolean;
  dir: string;
  state: DownloadState;
  progress: { pct: number; speed: string | null; eta: string | null } | null;
  log: { text: string; tag: LogTag }[];
  proc: ChildProcess | null;
  stopRequested: boolean;
  file: (DownloadedFile & { path: string }) | null;
  finishedAt: number | null;
}

const jobs = new Map<string, Job>();
const latestByOwner = new Map<string, string>();

export const runningCount = () => [...jobs.values()].filter((j) => j.state === "running").length;
export const anyRunning = () => runningCount() > 0;

function currentJob(owner: string): Job | undefined {
  const id = latestByOwner.get(owner);
  return id ? jobs.get(id) : undefined;
}

export function isOwnerRunning(owner: string): boolean {
  return currentJob(owner)?.state === "running";
}

/** State for an owner's event-stream snapshot. */
export function ownerSnapshot(owner: string) {
  const j = currentJob(owner);
  return {
    download: j?.state ?? ("idle" as DownloadState),
    progress: j?.progress ?? null,
    file: j?.file ? publicFile(j.file) : null,
    log: j?.log.slice(-200) ?? [],
  };
}

/** Sign-in replaces the session id; the user's job follows it. */
export function transferOwner(oldOwner: string, newOwner: string): void {
  const id = latestByOwner.get(oldOwner);
  if (!id) return;
  latestByOwner.delete(oldOwner);
  latestByOwner.set(newOwner, id);
  const j = jobs.get(id);
  if (j) j.owner = newOwner;
}

function emit(j: Job, ev: ServerEvent) {
  if (ev.type === "log") {
    j.log.push({ text: ev.text, tag: ev.tag });
    if (j.log.length > MAX_LOG) j.log.splice(0, j.log.length - MAX_LOG);
  }
  sendTo(j.owner, ev);
}

function setState(j: Job, s: DownloadState) {
  j.state = s;
  emit(j, { type: "download-state", state: s });
}

const publicFile = ({ name, url, size, expiresAt }: DownloadedFile): DownloadedFile => ({ name, url, size, expiresAt });

export function startJob(
  owner: string,
  guest: boolean,
  exe: string,
  req: DownloadRequest,
  saveDir: string,
): void {
  // Drop this owner's previous job (and its temporary files).
  const prev = currentJob(owner);
  if (prev) removeJob(prev);

  const id = crypto.randomBytes(12).toString("base64url");
  const dir = path.join(JOBS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  const job: Job = {
    id,
    owner,
    guest,
    dir,
    state: "running",
    progress: null,
    log: [],
    proc: null,
    stopRequested: false,
    file: null,
    finishedAt: null,
  };
  jobs.set(id, job);
  latestByOwner.set(owner, id);

  const args = buildArgs(req, dir, { guest, maxFilesize: guest ? env.guestMaxFilesize : undefined });
  const log = (text: string, tag: LogTag = "") => emit(job, { type: "log", text, tag });
  log("── Starting download ──", "info");
  // Only admins see the full command line (it contains server paths).
  if (!guest) log("$ " + [exe, ...args].map(displayArg).join(" "), "dim");

  const child = spawn(exe, args, { windowsHide: true, env: childEnv });
  job.proc = child;
  setState(job, "running");

  // Hide the job folder's server path in yt-dlp's own messages.
  const hidePath = (line: string) => line.split(dir + path.sep).join("");

  const lines = makeLineSplitter((raw) => {
    const line = hidePath(raw);
    emit(job, { type: "log", text: line, tag: classifyLine(line) });
    if (line.includes("[download]") && line.includes("%")) {
      const p = parseProgress(line);
      if (p.pct !== null) {
        job.progress = { pct: p.pct, speed: p.speed, eta: p.eta };
        emit(job, { type: "progress", ...job.progress });
      }
    }
  });
  child.stdout.setEncoding("utf8").on("data", lines.push);
  child.stderr.setEncoding("utf8").on("data", lines.push);
  child.on("error", (err) => log(`✗ Could not start yt-dlp: ${err.message}`, "err"));

  child.on("close", (code) => {
    lines.flush();
    job.proc = null;
    job.finishedAt = Date.now();
    if (job.stopRequested) {
      log("⏹ Stopped by user.", "warn");
      setState(job, "stopped");
      cleanDir(job);
    } else if (code === 0) {
      try {
        finish(job, saveDir);
        log("✓ Download complete!", "ok");
        setState(job, "done");
      } catch (e) {
        log(`✗ ${(e as Error).message}`, "err");
        setState(job, "error");
      }
    } else {
      log(`✗ Exit code ${code}`, "err");
      setState(job, "error");
      cleanDir(job);
    }
  });
}

/** Locate the finished file; move admin files to the "Save to" folder. */
function finish(job: Job, saveDir: string) {
  const files = fs
    .readdirSync(job.dir)
    .filter((f) => !/\.(part|ytdl|temp)$/i.test(f) && !f.includes(".part-Frag"))
    .map((f) => ({ f, size: fs.statSync(path.join(job.dir, f)).size }))
    .sort((a, b) => b.size - a.size);
  if (!files.length) {
    // e.g. --max-filesize skipped it.
    throw new Error("No file was produced (it may be larger than the allowed size).");
  }
  const { f, size } = files[0];
  let filePath = path.join(job.dir, f);
  let expiresAt: number | null = Date.now() + env.jobTtlMinutes * 60_000;

  if (!job.guest) {
    fs.mkdirSync(saveDir, { recursive: true });
    const dest = uniquePath(path.join(saveDir, f));
    moveFile(filePath, dest);
    filePath = dest;
    expiresAt = null;
    emit(job, { type: "log", text: `  Saved to ${dest}`, tag: "dim" });
    cleanDir(job);
  }
  job.file = { name: path.basename(filePath), path: filePath, size, url: `/api/jobs/${job.id}/file`, expiresAt };
  emit(job, { type: "file", file: publicFile(job.file) });
}

function uniquePath(p: string): string {
  if (!fs.existsSync(p)) return p;
  const { dir, name, ext } = path.parse(p);
  for (let i = 1; ; i++) {
    const q = path.join(dir, `${name} (${i})${ext}`);
    if (!fs.existsSync(q)) return q;
  }
}

function moveFile(from: string, to: string) {
  try {
    fs.renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    fs.copyFileSync(from, to);
    fs.rmSync(from);
  }
}

/** The finished file of a job, if `owner` may download it. */
export function jobFile(owner: string, id: string): { path: string; name: string } | null {
  const j = jobs.get(id);
  if (!j || j.owner !== owner || !j.file) return null;
  if (!fs.existsSync(j.file.path)) return null;
  return { path: j.file.path, name: j.file.name };
}

export function stopJob(owner: string): boolean {
  const j = currentJob(owner);
  if (!j?.proc || j.proc.pid === undefined) return false;
  j.stopRequested = true;
  emit(j, { type: "log", text: "Stopping…", tag: "warn" });
  killTree(j.proc);
  return true;
}

export function stopAll(): void {
  for (const j of jobs.values()) {
    if (j.proc) {
      j.stopRequested = true;
      killTree(j.proc);
    }
  }
}

function killTree(proc: ChildProcess) {
  if (isWin) {
    // yt-dlp.exe is a launcher that starts a child process; /T kills the whole tree.
    execFile("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { windowsHide: true }, () => {});
  } else {
    proc.kill("SIGTERM");
  }
}

function cleanDir(j: Job) {
  fs.rm(j.dir, { recursive: true, force: true }, () => {});
}

function removeJob(j: Job) {
  if (j.proc) killTree(j.proc);
  cleanDir(j);
  jobs.delete(j.id);
}

/** Delete expired jobs and their files. */
export function sweep(now = Date.now()): void {
  const ttl = env.jobTtlMinutes * 60_000;
  for (const j of jobs.values()) {
    if (j.state !== "running" && j.finishedAt !== null && now - j.finishedAt > ttl) {
      removeJob(j);
      if (latestByOwner.get(j.owner) === j.id) latestByOwner.delete(j.owner);
    }
  }
}

/** On start-up: nothing in jobs/ belongs to a live job, so clear it. */
export function initJobs(): void {
  fs.rmSync(JOBS_DIR, { recursive: true, force: true });
  fs.mkdirSync(JOBS_DIR, { recursive: true });
  setInterval(() => sweep(), 60_000).unref();
}
