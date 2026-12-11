import { useEffect, useRef, useState } from "react";
import type { AppConfig } from "../shared/types";
import { api, DEFAULT_API_URL } from "./api";

interface Props {
  config: AppConfig;
  onClose: () => void;
  onSaved: (cfg: AppConfig) => void;
}

export function SettingsDialog({ config, onClose, onSaved }: Props) {
  const [draft, setDraft] = useState<AppConfig>(config);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const set = <K extends keyof AppConfig>(k: K, v: AppConfig[K]) => setDraft((d) => ({ ...d, [k]: v }));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      onSaved(await api.saveConfig(draft));
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} className="dialog" onClose={onClose} aria-labelledby="settings-title">
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <header className="dialog-head">
          <h2 id="settings-title">⚙ Settings</h2>
        </header>

        <div className="dialog-body">
          <label className="section" htmlFor="s-api">GitHub Releases API URL</label>
          <div className="row">
            <input id="s-api" className="input grow" value={draft.github_api_url} onChange={(e) => set("github_api_url", e.target.value)} />
            <button type="button" className="btn small" onClick={() => set("github_api_url", DEFAULT_API_URL)}>
              Reset default
            </button>
          </div>
          <p className="hint">Must be an https://api.github.com releases/latest URL returning JSON with an “assets” list.</p>

          <label className="section" htmlFor="s-asset">Executable asset filename</label>
          <input id="s-asset" className="input narrow" value={draft.asset_name} onChange={(e) => set("asset_name", e.target.value)} />
          <p className="hint">Filename exactly as listed in the GitHub release (e.g. “yt-dlp.exe” or “yt-dlp_linux”).</p>

          <label className="section" htmlFor="s-dir">Folder to save the yt-dlp executable</label>
          <input id="s-dir" className="input" value={draft.ytdlp_dir} onChange={(e) => set("ytdlp_dir", e.target.value)} />
          <p className="hint">Full path on the machine running the server. The executable is saved here and looked up here first.</p>

          <label className="check">
            <input type="checkbox" checked={draft.auto_update} onChange={(e) => set("auto_update", e.target.checked)} />
            Automatically check for yt-dlp updates when the server starts
          </label>

          {error && <p className="form-error" role="alert">{error}</p>}
        </div>

        <footer className="dialog-foot">
          <button type="button" className="btn" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="submit" className="btn accent" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
