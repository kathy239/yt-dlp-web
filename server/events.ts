import type { Response } from "express";
import type { LogTag, Role, ServerEvent, Tone } from "../shared/types.js";

/**
 * Event streams, kept per session so each visitor only ever receives
 * messages about their own download. Admin-only messages (yt-dlp updates)
 * go to admin sessions.
 */
interface Client {
  res: Response;
  sessionId: string;
  role: Role;
}

const clients = new Set<Client>();
const MAX_STREAMS_PER_SESSION = 4;

export function addClient(res: Response, sessionId: string, role: Role, first: ServerEvent): boolean {
  if ([...clients].filter((c) => c.sessionId === sessionId).length >= MAX_STREAMS_PER_SESSION) return false;
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no", // nginx: don't buffer the stream
  });
  res.write(`data: ${JSON.stringify(first)}\n\n`);
  const client: Client = { res, sessionId, role };
  clients.add(client);
  // A real event (not a comment) so the client can tell a live stream from a stalled one.
  const ping = setInterval(() => res.write("event: ping\ndata: {}\n\n"), 15_000);
  res.on("close", () => {
    clearInterval(ping);
    clients.delete(client);
  });
  return true;
}

function write(c: Client, ev: ServerEvent) {
  c.res.write(`data: ${JSON.stringify(ev)}\n\n`);
}

export function sendTo(sessionId: string, ev: ServerEvent): void {
  for (const c of clients) if (c.sessionId === sessionId) write(c, ev);
}

export function sendToAdmins(ev: ServerEvent): void {
  for (const c of clients) if (c.role === "admin") write(c, ev);
}

/** Close a session's streams (after sign-in/out the browser reconnects with its new session). */
export function closeSession(sessionId: string): void {
  for (const c of clients) if (c.sessionId === sessionId) c.res.end();
}

export const adminLog = (text: string, tag: LogTag = "") => sendToAdmins({ type: "log", text, tag });
export const ytdlpLabel = (text: string, tone: Tone = "muted") => sendToAdmins({ type: "ytdlp-label", text, tone });
