// Deployment settings, read once from environment variables (or a .env file via `npm start`).

function int(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
}

function list(name: string, fallback: string[]): string[] {
  const v = process.env[name];
  return v ? v.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) : fallback;
}

const production = process.env.NODE_ENV === "production";

export const env = {
  production,
  /** Interface to listen on. Keep 127.0.0.1 behind a reverse proxy (recommended). */
  host: process.env.HOST ?? "127.0.0.1",
  port: int("API_PORT", 5174),
  /** Host names the site is served under, e.g. "yt.example.com". Requests for other hosts are refused. */
  allowedHosts: list("ALLOWED_HOSTS", ["localhost", "127.0.0.1", "[::1]"]),
  /** Set when behind a reverse proxy so client IPs (for rate limits) come from X-Forwarded-For. */
  trustProxy: process.env.TRUST_PROXY === "1" || process.env.TRUST_PROXY === "true",
  /** Mark cookies Secure (HTTPS only). On by default in production. */
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === "1" : production,
  /** Downloads that may run at the same time across all users. */
  maxJobs: int("MAX_JOBS", 3),
  /** yt-dlp --max-filesize for guests, e.g. "1G" or "500M". */
  guestMaxFilesize: process.env.GUEST_MAX_FILESIZE ?? "1G",
  /** Minutes a finished download stays available before it is deleted. */
  jobTtlMinutes: int("JOB_TTL_MINUTES", 60),
  /** Guest requests (Fetch Info + Download) allowed per IP per 10 minutes. */
  guestRequestsPer10Min: int("GUEST_RATE_LIMIT", 30),
};
