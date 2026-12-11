import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

// Use a throwaway users file and app folder; set before the server modules load.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ytw-test-"));
process.env.YTDLP_WEB_HOME = tmp;
process.env.YTDLP_WEB_USERS = path.join(tmp, "users.json");

const { saveUser, verifyPassword, hashPassword, weakUsers } = await import("./auth.js");
const { createApp } = await import("./app.js");

saveUser("tester", "correct horse battery staple");

let base = "";
let server: import("node:http").Server;

before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function req(method: string, p: string, opts: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(base + p, {
    method,
    headers: {
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      ...opts.headers,
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  return { status: res.status, cookie, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}

test("passwords are hashed and verified", () => {
  const h = hashPassword("s3cret");
  assert.ok(h.startsWith("scrypt$"));
  assert.ok(!h.includes("s3cret"));
  assert.ok(verifyPassword("s3cret", h));
  assert.ok(!verifyPassword("wrong", h));
});

test("default passwords are detected", () => {
  saveUser("root", "password");
  assert.deepEqual(weakUsers(), ["root"]);
  saveUser("root", "a much better password 123");
  assert.deepEqual(weakUsers(), []);
});

test("guests cannot reach admin routes", async () => {
  const s = await req("GET", "/api/session");
  assert.equal(s.json?.role, "guest");
  const cookie = s.cookie!;
  assert.equal((await req("GET", "/api/config", { cookie })).status, 403);
  assert.equal((await req("PUT", "/api/config", { cookie, body: {} })).status, 403);
  assert.equal((await req("GET", "/api/status", { cookie })).status, 403);
  assert.equal((await req("POST", "/api/update", { cookie, body: {} })).status, 403);
  // Without any cookie too.
  assert.equal((await req("GET", "/api/config")).status, 403);
});

test("wrong password is refused, right one grants admin with a new session id", async () => {
  const guest = (await req("GET", "/api/session")).cookie!;
  const bad = await req("POST", "/api/login", { cookie: guest, body: { username: "tester", password: "nope" } });
  assert.equal(bad.status, 401);
  const unknown = await req("POST", "/api/login", { cookie: guest, body: { username: "ghost", password: "nope" } });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.json?.error, bad.json?.error, "same message for unknown users");

  const ok = await req("POST", "/api/login", { cookie: guest, body: { username: "tester", password: "correct horse battery staple" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json?.role, "admin");
  assert.ok(ok.cookie && ok.cookie !== guest, "session id rotates on sign-in");
  assert.equal((await req("GET", "/api/config", { cookie: ok.cookie })).status, 200);
  assert.equal((await req("GET", "/api/config", { cookie: guest })).status, 403, "old id is dead");

  const out = await req("POST", "/api/logout", { cookie: ok.cookie });
  assert.equal(out.json?.role, "guest");
  assert.equal((await req("GET", "/api/config", { cookie: ok.cookie })).status, 403);
});

/** Raw request: fetch() won't let a test set Host or Origin. */
function raw(method: string, p: string, headers: Record<string, string>): Promise<number> {
  const u = new URL(base + p);
  return new Promise((resolve, reject) => {
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname, method, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    r.on("error", reject);
    r.end(method === "POST" ? "{}" : undefined);
  });
}

test("other websites and unknown hosts are refused", async () => {
  const json = { "Content-Type": "application/json" };
  assert.equal(await raw("POST", "/api/stop", { ...json, Origin: "https://evil.example" }), 403);
  assert.equal(await raw("GET", "/api/session", { Host: "evil.example" }), 403);
  assert.equal(await raw("POST", "/api/stop", { ...json, Origin: `http://localhost` }), 200);
});

test("guests cannot point the server at internal addresses", async () => {
  const r = await req("POST", "/api/info", { body: { url: "http://169.254.169.254/latest/meta-data/" } });
  assert.equal(r.status, 400);
  const d = await req("POST", "/api/download", {
    body: { url: "http://localhost:5174/api/config", mode: "video", resolution: "best", format: "mp4", audioFormat: "mp3" },
  });
  assert.equal(d.status, 400);
});

test("a guest cannot fetch someone else's file", async () => {
  assert.equal((await req("GET", "/api/jobs/abc123/file")).status, 404);
});

test("login attempts are rate limited", async () => {
  let last = 0;
  for (let i = 0; i < 12; i++) {
    last = (await req("POST", "/api/login", { body: { username: "limit-test", password: "x" } })).status;
  }
  assert.equal(last, 429);
});

test("the admin users file is ignored by git", (t) => {
  try {
    const out = execFileSync("git", ["check-ignore", "yt-dlp-web.users.json", ".env"], { encoding: "utf8" });
    assert.match(out, /yt-dlp-web\.users\.json/);
    assert.match(out, /\.env/);
  } catch (e) {
    if ((e as { status?: number }).status === 1) assert.fail("yt-dlp-web.users.json or .env is NOT git-ignored");
    t.skip("git not available");
  }
});
