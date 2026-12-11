import { loadUsers, USERS_FILE, weakUsers } from "./auth.js";
import { createApp } from "./app.js";
import { getConfig } from "./config.js";
import { env } from "./env.js";
import { anyRunning, initJobs, stopAll } from "./jobs.js";
import { runUpdate } from "./updater.js";

// Refuse to go public with a default password.
const weak = weakUsers();
if (weak.length) {
  const msg = `Account(s) with a default password: ${weak.join(", ")}. Change it with: npm run set-password -- <username>`;
  if (env.production) {
    console.error(`✗ ${msg}\n  Refusing to start in production.`);
    process.exit(1);
  }
  console.warn(`⚠ ${msg}`);
}
if (!loadUsers().length) {
  console.warn(`⚠ No admin account in ${USERS_FILE}. Create one with: npm run set-password -- <username>`);
}
if (env.production && !env.cookieSecure) {
  console.warn("⚠ COOKIE_SECURE is off: sign-in cookies will be sent over plain HTTP.");
}

initJobs();

createApp().listen(env.port, env.host, () => {
  console.log(`yt-dlp-web server on http://${env.host}:${env.port}  (hosts: ${env.allowedHosts.join(", ")})`);
  const cfg = getConfig();
  if (cfg.auto_update) setTimeout(() => runUpdate(cfg, true), 1200);
});

function shutdown() {
  if (anyRunning()) {
    stopAll();
    // Give taskkill / SIGTERM a moment to reach the yt-dlp process trees.
    setTimeout(() => process.exit(0), 750);
    return;
  }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
