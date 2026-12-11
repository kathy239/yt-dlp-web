import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { validateConfig, DEFAULT_CONFIG } from "./config.js";
import { buildArgs, checkPublicUrl, classifyLine, isPrivateAddress, parseInfo, parseProgress, validateDownloadRequest, validateUrl } from "./ytdlp.js";

const base = { url: "https://www.youtube.com/watch?v=abc", mode: "video", resolution: "best", format: "mp4", audioFormat: "mp3" };

test("parseProgress reads percent, speed and ETA", () => {
  assert.deepEqual(parseProgress("[download]  42.3% of   10.00MiB at    1.23MiB/s ETA 00:05"), {
    pct: 42.3,
    speed: "1.23MiB/s",
    eta: "00:05",
  });
  assert.deepEqual(parseProgress("[download] 100% of 10.00MiB in 00:00:03 at 3.1MiB/s"), {
    pct: 100,
    speed: "3.1MiB/s",
    eta: null,
  });
  assert.equal(parseProgress("[download]   5.0% of ~ 1.00GiB at Unknown B/s ETA Unknown").eta, null);
});

test("classifyLine tags lines like the desktop app", () => {
  assert.equal(classifyLine("ERROR: Unsupported URL"), "err");
  assert.equal(classifyLine("WARNING: something"), "warn");
  assert.equal(classifyLine("[download]  12.0% of 3MiB"), "ok");
  assert.equal(classifyLine('[Merger] Merging formats into "x.mp4"'), "info");
  assert.equal(classifyLine("[youtube] abc: Downloading webpage"), "");
});

test("buildArgs: video at best quality", () => {
  const { req } = validateDownloadRequest(base);
  const args = buildArgs(req!, "/out");
  assert.deepEqual(args, [
    "--encoding",
    "utf-8",
    "--newline",
    "--no-mtime",
    "-o",
    path.join("/out", "%(title).150B.%(ext)s"),
    "-f",
    "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best",
    "--merge-output-format",
    "mp4",
    "--",
    base.url,
  ]);
});

test("buildArgs: capped resolution and audio mode", () => {
  const v = buildArgs(validateDownloadRequest({ ...base, resolution: "720p", format: "mkv" }).req!, "/o");
  assert.ok(v.includes("bestvideo[height<=720][ext=mkv]+bestaudio[ext=m4a]/bestvideo[height<=720]+bestaudio/best[height<=720]/best"));
  const a = buildArgs(validateDownloadRequest({ ...base, mode: "audio", audioFormat: "flac" }).req!, "/o");
  assert.deepEqual(a.slice(6, 11), ["-x", "--audio-format", "flac", "--audio-quality", "0"]);
  assert.deepEqual(a.slice(-2), ["--", base.url]);
});

test("URLs that could be read as options are rejected", () => {
  assert.ok(validateUrl("--exec calc"));
  assert.ok(validateUrl("-o /etc/passwd"));
  assert.ok(validateUrl("file:///C:/Windows/win.ini"));
  assert.ok(validateUrl(""));
  assert.equal(validateUrl("https://youtu.be/abc"), null);
});

test("download requests with unknown options are rejected", () => {
  assert.ok(validateDownloadRequest({ ...base, format: "exe" }).error);
  assert.ok(validateDownloadRequest({ ...base, resolution: "720p]+x" }).error);
  assert.ok(validateDownloadRequest({ ...base, mode: "both" }).error);
  assert.equal(validateDownloadRequest({ ...base, resolution: "4320p" }).error, undefined);
});

test("parseInfo extracts heights highest first", () => {
  const info = parseInfo(
    JSON.stringify({
      title: "T",
      uploader: "U",
      duration_string: "3:21",
      formats: [{ height: 360 }, { height: 1080 }, { height: 720 }, { height: 1080 }, {}, { height: null }],
    }),
  );
  assert.deepEqual(info.resolutions, ["1080p", "720p", "360p"]);
  assert.equal(info.title, "T");
});

test("validateConfig rejects unsafe yt-dlp settings", () => {
  assert.ok(validateConfig(DEFAULT_CONFIG).config);
  assert.ok(validateConfig({ ...DEFAULT_CONFIG, github_api_url: "http://evil.example/latest" }).errors.length);
  assert.ok(validateConfig({ ...DEFAULT_CONFIG, asset_name: "../evil.exe" }).errors.length);
  assert.ok(validateConfig({ ...DEFAULT_CONFIG, output_dir: "relative/dir" }).errors.length);
  assert.ok(validateConfig({ ...DEFAULT_CONFIG, auto_update: "yes" }).errors.length);
});

test("guest downloads: single video, size cap, no generic extractor", () => {
  const args = buildArgs(validateDownloadRequest(base).req!, "/o", { guest: true, maxFilesize: "2G" });
  for (const a of ["--no-playlist", "--max-filesize", "2G", "--use-extractors", "default,-generic"]) assert.ok(args.includes(a), a);
  assert.deepEqual(args.slice(-2), ["--", base.url]);
  assert.ok(!buildArgs(validateDownloadRequest(base).req!, "/o").includes("--no-playlist"));
});

test("internal addresses are blocked for guests", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.10", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1"]) {
    assert.ok(isPrivateAddress(ip), ip);
  }
  assert.ok(!isPrivateAddress("142.250.72.14"));
  assert.ok(await checkPublicUrl("http://localhost:5174/api/config"));
  assert.ok(await checkPublicUrl("http://169.254.169.254/latest/meta-data/"));
  assert.ok(await checkPublicUrl("http://[::1]/"));
  assert.equal(await checkPublicUrl("http://142.250.72.14/"), null);
});

test("parseInfo reports unsupported sites instead of crashing", () => {
  assert.throws(() => parseInfo("null"), /not supported/);
});
