import { useEffect, useRef, useState } from "react";
import type { SessionInfo } from "../shared/types";
import { api } from "./api";

interface Props {
  onClose: () => void;
  onSignedIn: (s: SessionInfo) => void;
}

export function LoginDialog({ onClose, onSignedIn }: Props) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await api.login(username.trim(), password));
    } catch (e) {
      setError((e as Error).message);
      setPassword("");
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="dialog narrow-dialog" onClose={onClose} aria-labelledby="login-title">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <header className="dialog-head">
          <h2 id="login-title">Admin sign-in</h2>
        </header>
        <div className="dialog-body">
          <label className="section" htmlFor="l-user">Username</label>
          <input
            id="l-user"
            className="input"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            autoFocus
          />
          <label className="section" htmlFor="l-pass">Password</label>
          <input
            id="l-pass"
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          {error && <p className="form-error" role="alert">{error}</p>}
        </div>
        <footer className="dialog-foot">
          <button type="button" className="btn" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="submit" className="btn accent" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
