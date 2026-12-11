import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AUDIO_FORMATS,
  RESOLUTIONS,
  VIDEO_FORMATS,
  type AppConfig,
  type AudioFormat,
  type DownloadState,
  type LogTag,
  type Mode,
  type ServerEvent,
  type Tone,
  type VideoFormat,
} from "../shared/types";
import { api } from "./api";
import { SettingsDialog } from "./SettingsDialog";
import { useServerEvents } from "./useServerEvents";

interface LogLine {
  id: number;
  text: string;
  tag: LogTag;
}

const MAX_LOG_LINES = 3000;
let nextLogId = 1;

export default function App() {
  // ── Settings ──
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [outputDir, setOutputDir] = useState("");
  const [outputDirError, setOutputDirError] = useState<string | null>(null);

  // ── Form ──
  const [url, setUrl] = useState("");
  const [mode, setMode] = useState<Mode>("video");
  const [resolution, setResolution] = useState("best");
  const [resolutions, setResolutions] = useState<string[]>([...RESOLUTIONS]);
  const [format, setFormat] = useState<VideoFormat>("mp4");
  const [audioFormat, setAudioFormat] = useState<AudioFormat>("mp3");
  const [notice, setNotice] = useState<string | null>(null);

  // ── yt-dlp manager ──
  const [ytdlp, setYtdlp] = useState<{ text: string; tone: Tone }>({ text: "Checking…", tone: "muted" });
  const [ffmpegMissing, setFfmpegMissing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<{ pct: number | null; label: string }>({ pct: 0, label: "" });

  // ── Download ──
  const [fetching, setFetching] = useState(false);
  const [download, setDownload] = useState<DownloadState>("idle");
  const [progress, setProgress] = useState<{ pct: number; speed: string | null; eta: string | null }>({ pct: 0, speed: null, eta: null });
  const [log, setLog] = useState<LogLine[]>([]);

  const addLog = useCallback((text: string, tag: LogTag = "") => {
    setLog((l) => {
      const next = [...l, { id: nextLogId++, text, tag }];
      return next.length > MAX_LOG_LINES ? next.slice(-MAX_LOG_LINES) : next;
    });
  }, []);

  const connected = useServerEvents((ev: ServerEvent) => {
    switch (ev.type) {
      case "log":
        addLog(ev.text, ev.tag);
        break;
      case "progress":
        setProgress({ pct: ev.pct, speed: ev.speed, eta: ev.eta });
        break;
      case "download-state":
        setDownload(ev.state);
        if (ev.state === "running") setProgress({ pct: 0, speed: null, eta: null });
        break;
      case "update-state":
        setUpdating(ev.running);
        break;
      case "update-progress":
        setUpdateProgress({ pct: ev.pct, label: ev.label });
        break;
      case "ytdlp-label":
        setYtdlp({ text: ev.text, tone: ev.tone });
        if (ev.tone === "ok") void checkVersion(true);
        break;
      case "snapshot":
        setDownload(ev.download);
        setUpdating(ev.updating);
        break;
    }
  });

  const checkVersion = useCallback(async (quiet = false) => {
    setChecking(true);
    try {
      const s = await api.status();
      if (!s.ytdlp.found) setYtdlp({ text: "Not found — use ⬇ Download / Update to install", tone: "err" });
      else if (s.ytdlp.error) setYtdlp({ text: `Error: ${s.ytdlp.error}`, tone: "err" });
      else if (!quiet) setYtdlp({ text: `Installed: ${s.ytdlp.version}`, tone: "ok" });
      setFfmpegMissing(!s.ffmpeg.found);
    } catch (e) {
      setYtdlp({ text: `Error: ${(e as Error).message}`, tone: "err" });
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    api
      .getConfig()
      .then((c) => {
        setConfig(c);
        setOutputDir(c.output_dir);
      })
      .catch((e: Error) => addLog(`✗ Could not load settings: ${e.message}`, "err"));
    void checkVersion();
  }, [addLog, checkVersion]);

  // ── Actions ──

  function needUrl(): string | null {
    const u = url.trim();
    if (!u) {
      setNotice("Please enter a video URL first.");
      return null;
    }
    setNotice(null);
    return u;
  }

  async function runUpdate() {
    try {
      await api.update();
      setNotice(null);
    } catch (e) {
      setNotice((e as Error).message);
    }
  }

  async function fetchInfo() {
    const u = needUrl();
    if (!u || fetching) return;
    setFetching(true);
    addLog("── Fetching video info… ──", "info");
    try {
      const info = await api.info(u);
      addLog(`✓ Title:    ${info.title}`, "ok");
      addLog(`  Uploader: ${info.uploader}`, "dim");
      addLog(`  Duration: ${info.duration}`, "dim");
      if (info.entries !== undefined) addLog(`  Playlist: ${info.entries} entries`, "dim");
      if (info.resolutions.length) {
        addLog(`  Resolutions: ${info.resolutions.join(", ")}`, "dim");
        setResolutions(["best", ...info.resolutions]);
        if (resolution !== "best" && !info.resolutions.includes(resolution)) setResolution("best");
      }
    } catch (e) {
      addLog(`✗ Error:\n${(e as Error).message}`, "err");
    } finally {
      setFetching(false);
    }
  }

  async function saveOutputDir() {
    if (!config || outputDir.trim() === config.output_dir) return true;
    try {
      const saved = await api.saveConfig({ ...config, output_dir: outputDir.trim() });
      setConfig(saved);
      setOutputDir(saved.output_dir);
      setOutputDirError(null);
      return true;
    } catch (e) {
      setOutputDirError((e as Error).message);
      return false;
    }
  }

  async function startDownload() {
    const u = needUrl();
    if (!u) return;
    if (!(await saveOutputDir())) return;
    try {
      await api.download({ url: u, mode, resolution, format, audioFormat });
    } catch (e) {
      setNotice((e as Error).message);
    }
  }

  async function stop() {
    try {
      await api.stop();
    } catch (e) {
      setNotice((e as Error).message);
    }
  }

  // ── Log auto-scroll (only when already at the bottom) ──
  const logRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  useLayoutEffect(() => {
    const el = logRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [log]);

  // ── Derived display ──
  const running = download === "running";
  const statusTone: Tone =
    download === "running" ? "warn" : download === "done" ? "ok" : download === "error" ? "err" : "muted";

  let progLabel = "";
  let progTone: Tone = "muted";
  let speedLabel = "";
  let barPct = progress.pct;
  if (download === "running") {
    progLabel = `${progress.pct.toFixed(1)}%`;
    progTone = progress.pct < 50 ? "err" : progress.pct < 90 ? "warn" : "ok";
    speedLabel = [progress.speed, progress.eta && `ETA ${progress.eta}`].filter(Boolean).join("  ");
  } else if (download === "done") {
    barPct = 100;
    progLabel = "100%";
    progTone = "ok";
    speedLabel = "Done ✓";
  } else if (download === "stopped") {
    progLabel = "Stopped";
    progTone = "warn";
  } else if (download === "error") {
    progLabel = "Error";
    progTone = "err";
  }

  return (
    <main className="app">
      <header className="header">
        <span className="logo" aria-hidden>▼</span>
        <h1>YT-DLP Downloader</h1>
        <span className="spacer" />
        {!connected && <span className="tone-err small">Server offline — reconnecting…</span>}
        <button className="icon-btn" title="Settings" aria-label="Settings" onClick={() => setSettingsOpen(true)} disabled={!config}>
          ⚙
        </button>
        <span className={`status-dot tone-${statusTone}`} title={`Download: ${download}`} aria-label={`Download status: ${download}`}>
          ●
        </span>
      </header>

      {/* yt-dlp manager */}
      <section className="card">
        <div className="row">
          <span className="tag">yt-dlp</span>
          <span className={`grow small tone-${ytdlp.tone}`}>{ytdlp.text}</span>
          <button className="btn small" onClick={() => void checkVersion()} disabled={checking}>
            {checking ? "Checking…" : "Check version"}
          </button>
          <button className="btn small accent2" onClick={() => void runUpdate()} disabled={updating || running}>
            ⬇ Download / Update
          </button>
        </div>
        {ffmpegMissing && (
          <p className="small tone-warn mt">
            ffmpeg was not found. Merging video + audio and audio extraction need it — install ffmpeg or put it in the yt-dlp folder.
          </p>
        )}
        {updating && (
          <div className="row mt">
            <Progress pct={updateProgress.pct} variant="orange" />
            <span className="small muted prog-side">{updateProgress.label}</span>
          </div>
        )}
      </section>

      {/* URL */}
      <section className="card">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void fetchInfo();
          }}
        >
          <label className="label" htmlFor="url">URL</label>
          <input
            id="url"
            className="input grow"
            type="url"
            placeholder="https://www.youtube.com/watch?v=…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            autoComplete="off"
          />
          <button type="submit" className="btn accent2" disabled={fetching}>
            {fetching ? "Fetching…" : "Fetch Info"}
          </button>
        </form>
        {notice && (
          <p className="small tone-warn mt" role="alert">
            {notice}
          </p>
        )}
      </section>

      {/* Options */}
      <section className="card options">
        <div className="opt">
          <span className="small muted">Mode</span>
          <div className="segmented" role="radiogroup" aria-label="Mode">
            <button role="radio" aria-checked={mode === "video"} className={mode === "video" ? "on" : ""} onClick={() => setMode("video")}>
              🎬 Video
            </button>
            <button role="radio" aria-checked={mode === "audio"} className={mode === "audio" ? "on" : ""} onClick={() => setMode("audio")}>
              🎵 Audio
            </button>
          </div>
        </div>
        <label className="opt">
          <span className="small muted">Res</span>
          <select className="input" value={resolution} onChange={(e) => setResolution(e.target.value)} disabled={mode === "audio"}>
            {resolutions.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <label className="opt">
          <span className="small muted">Format</span>
          {mode === "video" ? (
            <select className="input" value={format} onChange={(e) => setFormat(e.target.value as VideoFormat)}>
              {VIDEO_FORMATS.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          ) : (
            <select className="input" value={audioFormat} onChange={(e) => setAudioFormat(e.target.value as AudioFormat)}>
              {AUDIO_FORMATS.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          )}
        </label>
      </section>

      {/* Output dir */}
      <section className="card">
        <div className="row">
          <label className="label" htmlFor="outdir">Save to</label>
          <input
            id="outdir"
            className="input grow"
            value={outputDir}
            onChange={(e) => setOutputDir(e.target.value)}
            onBlur={() => void saveOutputDir()}
            onKeyDown={(e) => e.key === "Enter" && void saveOutputDir()}
            disabled={!config}
          />
        </div>
        {outputDirError && <p className="small tone-err mt">{outputDirError}</p>}
      </section>

      {/* Log */}
      <section className="card log-card">
        <div className="row">
          <span className="small muted grow">Output Log</span>
          <button className="btn small" onClick={() => setLog([])}>
            Clear
          </button>
        </div>
        <div
          className="log"
          ref={logRef}
          role="log"
          aria-live="polite"
          onScroll={(e) => {
            const el = e.currentTarget;
            stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
        >
          {log.map((l) => (
            <div key={l.id} className={l.tag ? `log-${l.tag}` : undefined}>
              {l.text}
            </div>
          ))}
        </div>
      </section>

      {/* Progress */}
      <div className="row">
        <Progress pct={barPct} variant="red" />
        <span className={`small prog-pct tone-${progTone}`}>{progLabel}</span>
        <span className={`small prog-speed ${download === "done" ? "tone-ok" : "muted"}`}>{speedLabel}</span>
      </div>

      <div className="row actions">
        <button className="btn large accent" onClick={() => void startDownload()} disabled={running || updating}>
          ⬇ Download
        </button>
        <span className="grow" />
        <button className="btn large stop" onClick={() => void stop()} disabled={!running}>
          ⏹ Stop
        </button>
      </div>

      {settingsOpen && config && (
        <SettingsDialog
          config={config}
          onClose={() => setSettingsOpen(false)}
          onSaved={(c) => {
            setConfig(c);
            setOutputDir(c.output_dir);
            setSettingsOpen(false);
            addLog("✓ Settings saved.", "ok");
            void checkVersion();
          }}
        />
      )}
    </main>
  );
}

function Progress({ pct, variant }: { pct: number | null; variant: "red" | "orange" }) {
  return (
    <div
      className={`progress ${variant} ${pct === null ? "indeterminate" : ""}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct ?? undefined}
    >
      <div className="fill" style={{ width: pct === null ? undefined : `${Math.min(100, Math.max(0, pct))}%` }} />
    </div>
  );
}
