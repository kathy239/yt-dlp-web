import type { Response } from "express";
import type { LogTag, ServerEvent, Tone } from "../shared/types.js";

const clients = new Set<Response>();

export function addClient(res: Response, first: ServerEvent): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.write(`data: ${JSON.stringify(first)}\n\n`);
  clients.add(res);
  // A real event (not a comment) so the client can tell a live stream from a stalled one.
  const ping = setInterval(() => res.write("event: ping\ndata: {}\n\n"), 15_000);
  res.on("close", () => {
    clearInterval(ping);
    clients.delete(res);
  });
}

export function broadcast(ev: ServerEvent): void {
  const msg = `data: ${JSON.stringify(ev)}\n\n`;
  for (const c of clients) c.write(msg);
}

export const log = (text: string, tag: LogTag = "") => broadcast({ type: "log", text, tag });
export const ytdlpLabel = (text: string, tone: Tone = "muted") => broadcast({ type: "ytdlp-label", text, tone });
