import express, { type NextFunction, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import type { SessionInfo } from "../shared/types.js";
import {
  checkCredentials,
  hit,
  requireAdmin,
  resetHits,
  sessionMiddleware,
  setRotateHandler,
  signIn,
  signOut,
} from "./auth.js";
import { getConfig, saveConfig, validateConfig } from "./config.js";
import { env } from "./env.js";
import { addClient, closeSession } from "./events.js";
import {
  anyRunning,
  isOwnerRunning,
  jobFile,
  ownerSnapshot,
  runningCount,
  startJob,
  stopJob,
  transferOwner,
} from "./jobs.js";
import { isUpdating, runUpdate } from "./updater.js";
import { checkPublicUrl, fetchInfo, findYtdlp, toolStatus, validateDownloadRequest, validateUrl } from "./ytdlp.js";

setRotateHandler((oldId, newId) => {
  transferOwner(oldId, newId);
  closeSession(oldId);
});

/**
 * Only the configured host names are served (blocks DNS rebinding), and
 * requests that carry an Origin must come from one of them (blocks other
 * websites from acting with a visitor's cookies). The session cookie is also
 * SameSite=Strict.
 */
function hostGuard(req: Request, res: Response, next: NextFunction) {
  const hostname = (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
  if (!env.allowedHosts.includes(hostname)) return res.status(403).json({ error: "Forbidden host." });
  const origin = req.headers.origin;
  if (origin) {
    let ok = false;
    try {
      ok = env.allowedHosts.includes(new URL(origin).hostname.toLowerCase());
    } catch {
      // Malformed Origin: reject.
    }
    if (!ok) return res.status(403).json({ error: "Forbidden origin." });
  }
  next();
}

function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
  );
  next();
}

/** Per-IP limit on guest requests that make the server do work. */
function guestLimit(req: Request, res: Response, next: NextFunction) {
  if (req.session.role === "admin") return next();
  if (!hit(`guest:${req.ip}`, env.guestRequestsPer10Min, 10 * 60_000)) {
    return res.status(429).json({ error: "Too many requests. Please wait a few minutes." });
  }
  next();
}

const info = (req: Request): SessionInfo => ({ role: req.session.role, username: req.session.username });

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  if (env.trustProxy) app.set("trust proxy", 1);

  app.use(hostGuard);
  app.use(securityHeaders);
  app.use(express.json({ limit: "16kb" }));

  const api = express.Router();
  api.use(sessionMiddleware);
  api.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  // ── Session ──
  api.get("/session", (req, res) => res.json(info(req)));

  api.post("/login", (req, res) => {
    const username = typeof req.body?.username === "string" ? req.body.username.slice(0, 100) : "";
    const password = typeof req.body?.password === "string" ? req.body.password.slice(0, 200) : "";
    const ipKey = `login:${req.ip}`;
    const userKey = `login-user:${username}`;
    // 10 attempts per IP and per username every 15 minutes.
    if (!hit(ipKey, 10, 15 * 60_000) || !hit(userKey, 10, 15 * 60_000)) {
      return res.status(429).json({ error: "Too many sign-in attempts. Try again later." });
    }
    if (!username || !password || !checkCredentials(username, password)) {
      return res.status(401).json({ error: "Wrong username or password." });
    }
    resetHits(ipKey);
    resetHits(userKey);
    signIn(req, res, username);
    res.json(info(req));
  });

  api.post("/logout", (req, res) => {
    signOut(req, res);
    res.json(info(req));
  });

  // ── Everyone: own download ──
  api.get("/events", (req, res) => {
    const s = req.session;
    const ok = addClient(res, s.id, s.role, {
      type: "snapshot",
      role: s.role,
      ...ownerSnapshot(s.id),
      updating: s.role === "admin" && isUpdating(),
    });
    if (!ok) res.status(429).json({ error: "Too many open tabs." });
  });

  api.post("/info", guestLimit, async (req, res) => {
    const guest = req.session.role !== "admin";
    const url = String(req.body?.url ?? "").trim();
    const err = validateUrl(url) ?? (guest ? await checkPublicUrl(url) : null);
    if (err) return res.status(400).json({ error: err });
    const exe = findYtdlp(getConfig());
    if (!exe) return res.status(503).json({ error: guest ? "The downloader is not available right now." : "yt-dlp not found. Use ⬇ Download / Update to install it." });
    try {
      res.json(await fetchInfo(exe, url, guest));
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  api.post("/download", guestLimit, async (req, res) => {
    const s = req.session;
    const guest = s.role !== "admin";
    const { req: dl, error } = validateDownloadRequest(req.body);
    if (!dl) return res.status(400).json({ error });
    if (guest) {
      const urlErr = await checkPublicUrl(dl.url);
      if (urlErr) return res.status(400).json({ error: urlErr });
    }
    if (isOwnerRunning(s.id)) return res.status(409).json({ error: "Your download is still running." });
    if (runningCount() >= env.maxJobs) return res.status(503).json({ error: "The server is busy. Please try again in a minute." });
    if (isUpdating()) return res.status(503).json({ error: "The downloader is being updated. Please try again shortly." });
    const cfg = getConfig();
    const exe = findYtdlp(cfg);
    if (!exe) return res.status(503).json({ error: guest ? "The downloader is not available right now." : "yt-dlp was not found. Use ⬇ Download / Update to install it." });
    try {
      startJob(s.id, guest, exe, dl, cfg.output_dir);
    } catch (e) {
      return res.status(500).json({ error: guest ? "Could not start the download." : (e as Error).message });
    }
    res.status(202).json({ ok: true });
  });

  api.post("/stop", (req, res) => {
    res.json({ stopped: stopJob(req.session.id) });
  });

  api.get("/jobs/:id/file", (req, res) => {
    const f = jobFile(req.session.id, req.params.id);
    if (!f) return res.status(404).json({ error: "File not found or expired." });
    res.download(f.path, f.name);
  });

  // ── Admin only ──
  api.get("/config", requireAdmin, (_req, res) => res.json(getConfig()));

  api.put("/config", requireAdmin, (req, res) => {
    const { config, errors } = validateConfig(req.body);
    if (!config) return res.status(400).json({ error: errors.join(" ") });
    try {
      saveConfig(config);
    } catch (e) {
      return res.status(500).json({ error: `Could not save config: ${(e as Error).message}` });
    }
    res.json(config);
  });

  api.get("/status", requireAdmin, async (_req, res) => {
    res.json(await toolStatus(getConfig()));
  });

  api.post("/update", requireAdmin, (req, res) => {
    if (anyRunning()) return res.status(409).json({ error: "Wait for running downloads to finish." });
    const started = runUpdate(getConfig(), Boolean(req.body?.silent));
    if (!started) return res.status(409).json({ error: "An update is already running." });
    res.status(202).json({ ok: true });
  });

  api.use((_req, res) => res.status(404).json({ error: "Not found." }));
  app.use("/api", api);

  // Serve the built React app (npm run build) when present.
  const clientDir = path.resolve("dist/client");
  if (fs.existsSync(path.join(clientDir, "index.html"))) {
    app.use(express.static(clientDir));
    app.get("*", (_req, res) => res.sendFile(path.join(clientDir, "index.html")));
  }

  return app;
}
