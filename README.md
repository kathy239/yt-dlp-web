# yt-dlp-web

A dark-themed web UI for [yt-dlp](https://github.com/yt-dlp/yt-dlp), built with React and Node.js.
It is a port of the Tkinter desktop app [yt-dlp-gui](../yt-dlp-gui) and does the same things:

- **Install / update yt-dlp** from the latest GitHub release, with a progress bar
- **Fetch Info** — title, uploader, duration and the resolutions actually available
- **Video** (best … 144p; mp4 / mkv / webm / avi) or **Audio** (mp3 / m4a / flac / wav / ogg / opus)
- **Live log and progress** (percent, speed, ETA) while yt-dlp runs, with **Stop**
- **Settings** for the release URL, asset file name, yt-dlp folder and auto-update

It runs **locally**: a small Node server on `127.0.0.1` runs yt-dlp on your machine and
saves files to a folder on that machine. It is not meant to be exposed to a network.

## Requirements

- Node.js 20+
- [ffmpeg](https://ffmpeg.org/) on `PATH` (or in the yt-dlp folder) — needed to merge video + audio and to extract audio.
  The app warns you when it can't find it.
- yt-dlp itself is optional: use **⬇ Download / Update** in the app to install it into `bin/`.

## Run

```powershell
npm install
npm run dev
```

Open http://127.0.0.1:5173. (`npm run dev` starts the API server on port 5174 and the Vite dev server on 5173.)

For everyday use, build once and run a single server:

```powershell
npm run build
npm start
```

Then open http://127.0.0.1:5174. Set `API_PORT` to use another port.

## Where things go

| What | Default | Change it in |
|---|---|---|
| Downloads | `./downloads` | the **Save to** field |
| yt-dlp executable | `./bin` (then this folder, then `PATH`) | Settings ⚙ |
| Settings | `./yt-dlp-web.config.json` | — |

Set `YTDLP_WEB_HOME` to keep all three somewhere other than the folder you run from.

## Project layout

```
server/   Express API: config, yt-dlp process control, updater, Server-Sent Events
shared/   Types used by both sides
src/      React front end (Vite)
```

## Differences from the desktop app

- Folder pickers are plain text fields (a browser can't open a native folder dialog for the server's disk).
- **Stop** kills yt-dlp's whole process tree and is reported as "Stopped", not as an error.
- yt-dlp output is forced to UTF-8, so non-English titles and messages display correctly.
- Errors from Fetch Info show yt-dlp's actual `ERROR:` line instead of the first 300 characters.
- Safety checks, since a web page talks to a server that runs programs:
  - the server listens on `127.0.0.1` only and rejects requests from other hosts or websites;
  - URLs must be `http(s)://` and are passed after `--`, so they can never be read as yt-dlp options;
  - the release URL must be on `api.github.com`, the asset name can't contain folders,
    and the download must come from `github.com`.

## Tests

```powershell
npm test
```

## License

GPL-3.0 — see [LICENSE](LICENSE).
