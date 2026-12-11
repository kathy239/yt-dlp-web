import express, { type NextFunction, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { getConfig, saveConfig, validateConfig } from "./config.js";
import { addClient, log } from "./events.js";
import { isUpdating, runUpdate } from "./updater.js";
import {
  downloadState,
  fetchInfo,
  findYtdlp,
  isDownloading,
  startDownload,
  stopDownload,
  toolStatus,
  validateDownloadRequest,
  validateUrl,
} from "./ytdlp.js";

const PORT = Number(process.env.API_PORT ?? 5174);
const HOST = "127.0.0.1";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const app = express();
app.disable("x-powered-by");

/**
 * This server runs programs on this machine, so only local pages may talk to it.
 * The Host check blocks DNS-rebinding; the Origin check blocks other websites
 * from posting to it from the user's browser.
 */
function localOnly(req: Request, res: Response, next: NextFunction) {
  const hostname = (req.headers.host ?? "").replace(/:\d+$/, "");
  if (!LOCAL_HOSTS.has(hostname)) return res.status(403).json({ error: "Forbidden host." });
  const origin = req.headers.origin;
  if (origin) {
    let ok = false;
    try {
      ok = LOCAL_HOSTS.has(new URL(origin).hostname);
    } catch {
      // Malformed Origin: reject.
    }
    if (!ok) return res.status(403).json({ error: "Forbidden origin." });
  }
  next();
}

app.use(localOnly);
app.use(express.json({ limit: "64kb" }));

const api = express.Router();

api.get("/events", (_req, res) => {
  addClient(res, { type: "snapshot", download: downloadState(), updating: isUpdating() });
});

api.get("/config", (_req, res) => {
  res.json(getConfig());
});

api.put("/config", (req, res) => {
  const { config, errors } = validateConfig(req.body);
  if (!config) return res.status(400).json({ error: errors.join(" ") });
  try {
    saveConfig(config);
  } catch (e) {
    return res.status(500).json({ error: `Could not save config: ${(e as Error).message}` });
  }
  res.json(config);
});

api.get("/status", async (_req, res) => {
  res.json(await toolStatus(getConfig()));
});

api.post("/update", (req, res) => {
  if (isDownloading()) return res.status(409).json({ error: "Wait for the current download to finish." });
  const started = runUpdate(getConfig(), Boolean(req.body?.silent));
  if (!started) return res.status(409).json({ error: "An update is already running." });
  res.status(202).json({ ok: true });
});

api.post("/info", async (req, res) => {
  const err = validateUrl(req.body?.url);
  if (err) return res.status(400).json({ error: err });
  const exe = findYtdlp(getConfig());
  if (!exe) return res.status(404).json({ error: "yt-dlp not found. Use ⬇ Download / Update to install it." });
  try {
    res.json(await fetchInfo(exe, String(req.body.url).trim()));
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

api.post("/download", (req, res) => {
  const { req: dl, error } = validateDownloadRequest(req.body);
  if (!dl) return res.status(400).json({ error });
  if (isDownloading()) return res.status(409).json({ error: "A download is already running." });
  if (isUpdating()) return res.status(409).json({ error: "Wait for the yt-dlp update to finish." });
  const cfg = getConfig();
  const exe = findYtdlp(cfg);
  if (!exe) return res.status(404).json({ error: "yt-dlp was not found. Use ⬇ Download / Update to install it." });
  try {
    startDownload(exe, dl, cfg.output_dir);
  } catch (e) {
    return res.status(500).json({ error: (e as Error).message });
  }
  res.status(202).json({ ok: true });
});

api.post("/stop", (_req, res) => {
  res.json({ stopped: stopDownload() });
});

app.use("/api", api);

// Serve the built React app (npm run build) when present.
const clientDir = path.resolve("dist/client");
if (fs.existsSync(path.join(clientDir, "index.html"))) {
  app.use(express.static(clientDir));
  app.get("*", (_req, res) => res.sendFile(path.join(clientDir, "index.html")));
}

app.listen(PORT, HOST, () => {
  console.log(`yt-dlp-web server on http://${HOST}:${PORT}`);
  const cfg = getConfig();
  if (cfg.auto_update) setTimeout(() => runUpdate(cfg, true), 1200);
});

process.on("SIGINT", () => {
  if (isDownloading()) {
    stopDownload();
    log("Server shutting down.", "warn");
    // Give taskkill / SIGTERM a moment to reach the yt-dlp process tree.
    setTimeout(() => process.exit(0), 750);
    return;
  }
  process.exit(0);
});
