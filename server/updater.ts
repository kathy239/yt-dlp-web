import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { AppConfig } from "../shared/types.js";
import { adminLog as log, sendToAdmins as broadcast, ytdlpLabel } from "./events.js";
import { getVersion } from "./ytdlp.js";

const UA = "yt-dlp-web/1.0";
let updating = false;

export const isUpdating = () => updating;

interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

const progress = (pct: number | null, label: string) => broadcast({ type: "update-progress", pct, label });

/** Download or update yt-dlp from the configured GitHub release. Returns false if already running. */
export function runUpdate(cfg: AppConfig, silent: boolean): boolean {
  if (updating) return false;
  updating = true;
  broadcast({ type: "update-state", running: true });
  progress(0, "Starting…");
  if (!silent) log("── yt-dlp download / update ──", "info");

  void doUpdate(cfg, silent).finally(() => {
    updating = false;
    broadcast({ type: "update-state", running: false });
  });
  return true;
}

async function doUpdate(cfg: AppConfig, silent: boolean): Promise<void> {
  const destPath = path.join(cfg.ytdlp_dir, cfg.asset_name);
  const tmpPath = destPath + ".tmp";

  try {
    // 1. Release metadata
    progress(0, "Fetching release info…");
    const relRes = await fetch(cfg.github_api_url, {
      headers: { "User-Agent": UA, Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!relRes.ok) throw new Error(`GitHub API returned ${relRes.status} ${relRes.statusText}`);
    const release = (await relRes.json()) as { tag_name?: string; assets?: ReleaseAsset[] };
    const tag = release.tag_name ?? "?";
    const assets = release.assets ?? [];
    const asset = assets.find((a) => a.name === cfg.asset_name);

    if (!asset) {
      const names = assets.slice(0, 10).map((a) => a.name).join(", ");
      log(
        `✗ Asset '${cfg.asset_name}' not found in release ${tag}.\n` +
          `  Available: ${names}\n  Tip: update 'Executable asset filename' in Settings ⚙`,
        "err",
      );
      ytdlpLabel(`Asset '${cfg.asset_name}' not in release ${tag} — check Settings`, "err");
      return;
    }
    if (!asset.browser_download_url.startsWith("https://github.com/")) {
      throw new Error(`Refusing to download from unexpected host: ${asset.browser_download_url}`);
    }

    if (!silent) {
      log(`  Release : ${tag}`, "dim");
      log(`  Asset   : ${asset.name}  (${((asset.size ?? 0) / 1024 / 1024).toFixed(1)} MB)`, "dim");
      log(`  URL     : ${asset.browser_download_url}`, "dim");
    }

    // 2. Already current?
    if (fs.existsSync(destPath)) {
      try {
        const installed = await getVersion(destPath);
        if (installed === tag) {
          log(`✓ Already up to date (${tag}).`, "ok");
          ytdlpLabel(`Up to date: ${tag}`, "ok");
          return;
        }
        if (!silent) log(`  Updating ${installed}  →  ${tag}`, "warn");
      } catch {
        // Existing file will not run: replace it.
      }
    }

    // 3. Stream the download with progress
    progress(0, "Connecting…");
    fs.mkdirSync(cfg.ytdlp_dir, { recursive: true });
    const dl = await fetch(asset.browser_download_url, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(10 * 60_000),
    });
    if (!dl.ok || !dl.body) throw new Error(`Download failed: ${dl.status} ${dl.statusText}`);
    const total = Number(dl.headers.get("content-length") ?? 0);
    const mb = (n: number) => (n / 1024 / 1024).toFixed(1);

    let received = 0;
    let lastSent = 0;
    const out = fs.createWriteStream(tmpPath);
    try {
      for await (const chunk of Readable.fromWeb(dl.body as import("node:stream/web").ReadableStream)) {
        received += (chunk as Buffer).length;
        if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
        const now = Date.now();
        if (now - lastSent > 100) {
          lastSent = now;
          if (total) progress((received * 100) / total, `${Math.round((received * 100) / total)}%  ${mb(received)} / ${mb(total)} MB`);
          else progress(null, `${mb(received)} MB downloaded`);
        }
      }
    } finally {
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    }
    if (total && received !== total) throw new Error(`Incomplete download (${received} of ${total} bytes).`);

    // 4. Replace the old binary
    fs.renameSync(tmpPath, destPath);
    if (process.platform !== "win32") fs.chmodSync(destPath, 0o755);

    progress(100, "Done");
    log(`✓ yt-dlp ${tag} installed  →  ${destPath}`, "ok");
    ytdlpLabel(`Installed: ${tag}`, "ok");
  } catch (e) {
    const err = e as Error;
    const network = err.name === "TimeoutError" || err.name === "TypeError";
    log(`✗ ${network ? "Network error" : "Update failed"}: ${err.message}`, "err");
    ytdlpLabel(`${network ? "Network error" : "Update failed"} — see log`, "err");
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath);
    } catch {
      // Ignore cleanup errors.
    }
  }
}
