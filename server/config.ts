import fs from "node:fs";
import path from "node:path";
import type { AppConfig } from "../shared/types.js";

/** Folder that holds the config file and the default bin/ and downloads/ folders. */
export const APP_DIR = path.resolve(process.env.YTDLP_WEB_HOME ?? process.cwd());
export const CONFIG_FILE = path.join(APP_DIR, "yt-dlp-web.config.json");

const isWin = process.platform === "win32";

export const DEFAULT_CONFIG: AppConfig = {
  github_api_url: "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest",
  asset_name: isWin ? "yt-dlp.exe" : process.platform === "darwin" ? "yt-dlp_macos" : "yt-dlp_linux",
  ytdlp_dir: path.join(APP_DIR, "bin"),
  auto_update: false,
  output_dir: path.join(APP_DIR, "downloads"),
};

let current: AppConfig = load();

function load(): AppConfig {
  const cfg = { ...DEFAULT_CONFIG };
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) as Partial<AppConfig>;
    const { config } = validateConfig({ ...cfg, ...raw });
    if (config) return config;
    console.warn(`Ignoring invalid ${CONFIG_FILE}; using defaults.`);
  } catch {
    // Missing or unreadable file: use defaults.
  }
  return cfg;
}

export function getConfig(): AppConfig {
  return { ...current };
}

export function saveConfig(cfg: AppConfig): void {
  current = { ...cfg };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(current, null, 2));
}

/**
 * Validate a full config object. The yt-dlp settings decide which file the server
 * downloads and then executes, so they are checked strictly.
 */
export function validateConfig(input: unknown): { config?: AppConfig; errors: string[] } {
  const errors: string[] = [];
  if (typeof input !== "object" || input === null) return { errors: ["Config must be an object."] };
  const c = input as Record<string, unknown>;

  const str = (k: keyof AppConfig) => (typeof c[k] === "string" ? (c[k] as string).trim() : "");

  const apiUrl = str("github_api_url");
  try {
    const u = new URL(apiUrl);
    if (u.protocol !== "https:" || u.hostname !== "api.github.com") {
      errors.push("GitHub API URL must be an https://api.github.com/… address.");
    }
  } catch {
    errors.push("GitHub API URL is not a valid URL.");
  }

  const asset = str("asset_name");
  if (!asset || /[\\/]/.test(asset) || asset === "." || asset === "..") {
    errors.push("Asset filename must be a plain file name (no folders).");
  }

  const ytdlpDir = str("ytdlp_dir");
  if (!ytdlpDir || !path.isAbsolute(ytdlpDir)) errors.push("yt-dlp folder must be an absolute path.");

  const outDir = str("output_dir");
  if (!outDir || !path.isAbsolute(outDir)) errors.push("Save folder must be an absolute path.");

  if (typeof c.auto_update !== "boolean") errors.push("auto_update must be true or false.");

  if (errors.length) return { errors };
  return {
    errors,
    config: {
      github_api_url: apiUrl,
      asset_name: asset,
      ytdlp_dir: path.normalize(ytdlpDir),
      auto_update: c.auto_update as boolean,
      output_dir: path.normalize(outDir),
    },
  };
}
