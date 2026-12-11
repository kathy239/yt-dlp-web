# yt-dlp-web

A dark-themed web UI for [yt-dlp](https://github.com/yt-dlp/yt-dlp), built with React and Node.js.
It is a port of the Tkinter desktop app [yt-dlp-gui](../yt-dlp-gui):

- **Fetch Info** — title, uploader, duration and the resolutions actually available
- **Video** (best … 144p; mp4 / mkv / webm / avi) or **Audio** (mp3 / m4a / flac / wav / ogg / opus)
- **Live log and progress** (percent, speed, ETA) while yt-dlp runs, with **Stop**
- **Save file** — the finished download is sent to your browser
- **Admin only:** install / update yt-dlp, check its version, Settings, and the server-side **Save to** folder

## Who can do what

| | Guest (not signed in) | Admin |
|---|---|---|
| Fetch Info, Download, Stop, Save file | ✓ own download only | ✓ own download only |
| Check version, Download / Update yt-dlp | — | ✓ |
| Settings, Save to folder | — | ✓ |
| Single videos only, size cap, rate limit | yes | no |
| Where the file goes | temporary folder, deleted after `JOB_TTL_MINUTES` | the **Save to** folder (kept) |

These rules are enforced by the server, not just hidden in the page. Each visitor only ever sees
their own log, progress and file.

## Requirements

- Node.js 22.9+
- [ffmpeg](https://ffmpeg.org/) on `PATH` (or in the yt-dlp folder) — needed to merge video + audio and to extract audio.
- yt-dlp itself is optional: an admin can install it into `bin/` with **⬇ Download / Update**.

## Admin accounts

Accounts live in `yt-dlp-web.users.json` as scrypt password hashes. That file is **git-ignored**
and must never be committed. Create or change an account with:

```powershell
npm run set-password -- admin
```

A local test account with a default password is fine for development, but in production
(`NODE_ENV=production`) the server **refuses to start** while any account still uses a default
password such as `admin`. Set a real one on the server with the command above.

## Run locally

```powershell
npm install
npm run dev
```

Open http://127.0.0.1:5173. (`npm run dev` starts the API server on port 5174 and the Vite dev server on 5173.)

## Deploy to a public server

1. Build and create the admin account on the server:

   ```powershell
   npm ci
   npm run build
   npm run set-password -- admin
   ```

2. Copy `.env.example` to `.env` and set `ALLOWED_HOSTS` to your domain. `npm start` reads `.env`.
3. Keep the app on `127.0.0.1` and put a reverse proxy with HTTPS in front of it. With Caddy:

   ```
   yt.example.com {
       reverse_proxy 127.0.0.1:5174 {
           flush_interval -1
       }
   }
   ```

   (`flush_interval -1` keeps the live log streaming. With nginx, set `proxy_buffering off` for `/api/events`.)
4. Run `npm start` under a process manager (systemd, pm2, …).

### Settings (`.env`)

| Variable | Default | Meaning |
|---|---|---|
| `NODE_ENV` | — | `production` turns on Secure cookies and the default-password check |
| `HOST` / `API_PORT` | `127.0.0.1` / `5174` | Where the server listens |
| `ALLOWED_HOSTS` | `localhost,127.0.0.1,[::1]` | Host names the site is served under; anything else is refused |
| `TRUST_PROXY` | off | Set to `1` behind a reverse proxy, so rate limits see real client IPs |
| `COOKIE_SECURE` | on in production | Send the sign-in cookie over HTTPS only |
| `MAX_JOBS` | `3` | Downloads running at once, across all users |
| `GUEST_MAX_FILESIZE` | `1G` | Largest file a guest may download |
| `GUEST_RATE_LIMIT` | `30` | Guest Fetch Info + Download requests per IP per 10 minutes |
| `JOB_TTL_MINUTES` | `60` | How long a finished guest file stays available |
| `YTDLP_WEB_HOME` | current folder | Where config, users file, `bin/`, `downloads/` and `jobs/` live |

### Security measures

- Sign-in: scrypt password hashes, a new session id on sign-in, `HttpOnly` + `SameSite=Strict`
  cookies, 10 attempts per IP and per username every 15 minutes, the same error for unknown users and wrong passwords.
- Requests for unknown host names, or from other websites (`Origin`), are refused.
- Guests can't make the server fetch internal addresses: URLs that point at localhost or private/link-local
  networks are refused, and yt-dlp's "generic" extractor (which downloads from any URL) is turned off for guests.
- URLs must be `http(s)://` and are passed after `--`, so they can never be read as yt-dlp options.
- Guests never see server paths or the yt-dlp command line.
- The yt-dlp update only downloads from GitHub releases.

## Project layout

```
server/   Express API: auth, config, download jobs, updater, Server-Sent Events
shared/   Types used by both sides
src/      React front end (Vite)
scripts/  set-password
```

## Tests

```powershell
npm test
```

## License

GPL-3.0 — see [LICENSE](LICENSE).
