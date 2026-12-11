import { useEffect, useRef, useState } from "react";
import type { ServerEvent } from "../shared/types";

/**
 * Subscribe to the server's event stream. The handler may change between renders.
 * EventSource retries dropped connections itself, but gives up for good when the
 * server (or the dev proxy) answers with an error, e.g. while the server restarts,
 * so a closed stream is reopened here with a backoff.
 */
export function useServerEvents(onEvent: (ev: ServerEvent) => void, enabled = true, key = ""): boolean {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let delay = 500;
    let disposed = false;
    let lastSeen = Date.now();
    const touch = () => (lastSeen = Date.now());

    const open = () => {
      touch();
      es = new EventSource("/api/events");
      es.addEventListener("ping", touch);
      es.onopen = () => {
        touch();
        delay = 500;
        setConnected(true);
      };
      es.onerror = () => {
        setConnected(false);
        if (es?.readyState === EventSource.CLOSED && !disposed) {
          retryTimer = setTimeout(open, delay);
          delay = Math.min(delay * 2, 8000);
        }
      };
      es.onmessage = (m) => {
        touch();
        try {
          handler.current(JSON.parse(m.data) as ServerEvent);
        } catch {
          // Ignore malformed messages.
        }
      };
    };
    open();

    // The server pings every 15 s. Silence means the stream stalled (a proxy can keep
    // a dead connection looking open), so drop it and reconnect.
    const watchdog = setInterval(() => {
      if (es && es.readyState !== EventSource.CLOSED && Date.now() - lastSeen > 40_000) {
        es.close();
        setConnected(false);
        clearTimeout(retryTimer);
        open();
      }
    }, 5_000);

    return () => {
      disposed = true;
      clearInterval(watchdog);
      clearTimeout(retryTimer);
      es?.close();
    };
    // `key` changes on sign-in/out: reconnect at once with the new session cookie.
  }, [enabled, key]);

  return connected;
}
