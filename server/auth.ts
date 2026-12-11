import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { NextFunction, Request, Response } from "express";
import type { Role } from "../shared/types.js";
import { APP_DIR } from "./config.js";
import { env } from "./env.js";

// ─── Users (stored as scrypt hashes in a git-ignored file) ────────────────────

export const USERS_FILE = path.resolve(process.env.YTDLP_WEB_USERS ?? path.join(APP_DIR, "yt-dlp-web.users.json"));

interface UserRecord {
  username: string;
  /** "scrypt$<N>$<salt b64>$<hash b64>" */
  password: string;
}

const SCRYPT_N = 16384;
const KEY_LEN = 64;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, KEY_LEN, { N: SCRYPT_N });
  return `scrypt$${SCRYPT_N}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, n, saltB64, hashB64] = stored.split("$");
  if (scheme !== "scrypt" || !n || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const actual = crypto.scryptSync(password, Buffer.from(saltB64, "base64"), expected.length, { N: Number(n) });
  return crypto.timingSafeEqual(actual, expected);
}

export function loadUsers(file = USERS_FILE): UserRecord[] {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8")) as { users?: UserRecord[] };
    return Array.isArray(data.users) ? data.users.filter((u) => u?.username && u?.password) : [];
  } catch {
    return [];
  }
}

export function saveUser(username: string, password: string, file = USERS_FILE): void {
  const users = loadUsers(file).filter((u) => u.username !== username);
  users.push({ username, password: hashPassword(password) });
  fs.writeFileSync(file, JSON.stringify({ users }, null, 2) + "\n", { mode: 0o600 });
}

/** A hash to compare against when the user does not exist, so timing does not reveal usernames. */
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString("hex"));

export function checkCredentials(username: string, password: string): boolean {
  const user = loadUsers().find((u) => u.username === username);
  const ok = verifyPassword(password, user?.password ?? DUMMY_HASH);
  return Boolean(user) && ok;
}

/** Users whose password is a well-known default. The server refuses to start with these in production. */
export function weakUsers(): string[] {
  return loadUsers()
    .filter((u) => ["admin", "password", u.username].some((p) => verifyPassword(p, u.password)))
    .map((u) => u.username);
}

// ─── Sessions (in memory; everyone gets one, signing in upgrades it) ──────────

export interface Session {
  id: string;
  role: Role;
  username?: string;
  lastSeen: number;
}

const COOKIE = "ytw_sid";
const MAX_SESSIONS = 5000;
const IDLE_MS = { admin: 12 * 3600_000, guest: 24 * 3600_000 };
const sessions = new Map<string, Session>();

/** Called when a session id changes (sign-in) so owned jobs can follow it. */
let onRotate: (oldId: string, newId: string) => void = () => {};
export const setRotateHandler = (fn: typeof onRotate) => (onRotate = fn);

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function setCookie(res: Response, id: string) {
  res.cookie(COOKIE, id, {
    httpOnly: true,
    sameSite: "strict",
    secure: env.cookieSecure,
    path: "/",
  });
}

function newSession(role: Role, username?: string): Session {
  if (sessions.size >= MAX_SESSIONS) {
    // Evict the least recently seen session (Map keeps insertion order; touch re-inserts).
    const oldest = sessions.keys().next().value;
    if (oldest) sessions.delete(oldest);
  }
  const s: Session = { id: crypto.randomBytes(32).toString("base64url"), role, username, lastSeen: Date.now() };
  sessions.set(s.id, s);
  return s;
}

declare module "express-serve-static-core" {
  interface Request {
    session: Session;
  }
}

/** Attach a session to every request, creating a guest one when needed. */
export function sessionMiddleware(req: Request, res: Response, next: NextFunction) {
  const id = parseCookies(req.headers.cookie)[COOKIE];
  let s = id ? sessions.get(id) : undefined;
  if (s && Date.now() - s.lastSeen > IDLE_MS[s.role]) {
    sessions.delete(s.id);
    s = undefined;
  }
  if (!s) {
    s = newSession("guest");
    setCookie(res, s.id);
  } else {
    s.lastSeen = Date.now();
    sessions.delete(s.id); // re-insert to keep the Map in least-recently-seen order
    sessions.set(s.id, s);
  }
  req.session = s;
  next();
}

/** Replace the session with a fresh one (new id, to prevent session fixation). */
function rotate(req: Request, res: Response, role: Role, username?: string): Session {
  const old = req.session;
  sessions.delete(old.id);
  const s = newSession(role, username);
  setCookie(res, s.id);
  onRotate(old.id, s.id);
  req.session = s;
  return s;
}

export const signIn = (req: Request, res: Response, username: string) => rotate(req, res, "admin", username);
export const signOut = (req: Request, res: Response) => rotate(req, res, "guest");

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.session?.role !== "admin") return res.status(403).json({ error: "Admin sign-in required." });
  next();
}

// ─── Rate limiting (fixed window, in memory) ──────────────────────────────────

const buckets = new Map<string, { count: number; resetAt: number }>();

/** Returns true when the key is still under `limit` hits in the current window. */
export function hit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + windowMs };
    buckets.set(key, b);
  }
  b.count++;
  return b.count <= limit;
}

export function resetHits(key: string) {
  buckets.delete(key);
}

setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
  for (const [id, s] of sessions) if (now - s.lastSeen > IDLE_MS[s.role]) sessions.delete(id);
}, 60_000).unref();
