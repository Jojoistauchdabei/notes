/* Federwerk: live notifications (Server-Sent Events).
 *
 * SSE rather than WebSocket: reconnect, Last-Event-ID and HTTP semantics are
 * already there. Deliberately conservative: an event carries NO payload, only
 * "pull now" - a misrouted channel cannot leak foreign content, and the
 * client keeps its single pull path.
 */

import type { ServerResponse } from 'node:http';

export interface SseClient {
  id: number;
  res: ServerResponse;
  userId: string;
  channels: string[];
  shareId: string | null;
  alive: boolean;
}

const clients = new Set<SseClient>();
let nextId = 1;

/* Who is watching which share? Otherwise a notification would only reach the
 * owner. The client names the share when subscribing; the caller has checked
 * it with readShare() beforehand. */
const watch = new Map<string, Set<string>>(); // shareId -> Set(userId)

function addWatch(shareId: string, userId: string): void {
  if (!watch.has(shareId)) watch.set(shareId, new Set());
  watch.get(shareId)!.add(userId);
}

function removeWatch(shareId: string, userId: string): void {
  const s = watch.get(shareId);
  if (s) { s.delete(userId); if (!s.size) watch.delete(shareId); }
}

/* Notify all logged-in users watching this share. The sender itself gets no
 * echo (it just wrote the event; an echo would redraw identically). */
export function notifyShare(shareId: string, userId: string): number {
  const watchers = watch.get(shareId);
  if (!watchers || !watchers.size) return 0;
  const self = userId;
  let n = 0;
  const targets = [...watchers].filter((u) => u !== self);
  for (const u of targets) n += notify(u, ['share_events'], shareId);
  return n;
}

export function subscribe(res: ServerResponse, userId: string, channels: string[], shareId?: string | null): SseClient {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // proxies/tunnels must not buffer the stream
  });
  res.write('retry: 5000\n\n');

  const client: SseClient = { id: nextId++, res, userId, channels, shareId: shareId || null, alive: true };
  clients.add(client);
  if (client.shareId) addWatch(client.shareId, userId);

  // comment lines keep the connection open through proxies/tunnels
  const beat = setInterval(() => {
    if (!client.alive) return;
    try { res.write(': ping\n\n'); } catch { drop(client); }
  }, 25000);

  const cleanup = (): void => { clearInterval(beat); drop(client); };
  res.on('close', cleanup);
  res.on('error', cleanup);
  return client;
}

function drop(client: SseClient): void {
  client.alive = false;
  clients.delete(client);
  if (client.shareId) removeWatch(client.shareId, client.userId);
  try { client.res.end(); } catch { /* ignore */ }
}

/* Notify all clients of one user that have the channel open. Foreign users
 * are never reached - channel assignment is part of subscribe, not a filter
 * applied at the end. */
export function notify(userId: string, channels: string[], shareId?: string | null): number {
  let n = 0;
  for (const c of [...clients]) {
    if (!c.alive || c.userId !== userId) continue;
    if (shareId && c.shareId && c.shareId !== shareId) continue;
    if (!channels.some((ch) => c.channels.includes(ch) || c.channels.includes('*'))) continue;
    try {
      const payload = JSON.stringify({ channels, at: Date.now() });
      c.res.write(`event: change\ndata: ${payload}\n\n`);
      n++;
    } catch {
      drop(c);
    }
  }
  return n;
}

export interface EventStats { clients: number; watching: number }

export const stats = (): EventStats => ({ clients: clients.size, watching: watch.size });

export const shutdown = (): void => { for (const c of [...clients]) drop(c); watch.clear(); };
