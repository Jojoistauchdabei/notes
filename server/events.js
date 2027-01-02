'use strict';
/* Federwerk: Live-Benachrichtigungen (Server-Sent Events).
 *
 * Warum SSE und nicht WebSocket: der alte Weg hatte zwei handgebaute
 * Sockets (Appwrite-Realtime) mit eigenem Auth-Frame, eigenem Ping und
 * eigenem Reconnect. SSE braucht davon nichts - reconnect, Last-Event-ID
 * und die HTTP-Semantik sind schon drin. Ausserdem ist die Verbindung in
 * eine Richtung, was hier genau der Fall ist: der Server sagt "da ist etwas
 * neu", der Client holt den Delta-Pull ueber normales HTTP.
 *
 * Der allgemeine Change-Kanal traegt keine Nutzdaten. Share-Events laufen
 * ueber einen separat auf die vorher autorisierte Freigabe begrenzten Kanal;
 * so kann die bereits gepruefte Zeile ohne zusaetzlichen HTTP-Abruf ankommen.
 */

const clients = new Set();

/* Wer schaut auf welche Freigabe? Ohne das kaeme eine Benachrichtigung nur
 * beim Besitzer an, und Gaeste saehen neue Striche erst beim naechsten Poll -
 * bei Liveshare genau das, was man nicht will. Der Client nennt die
 * Freigabe beim Abonnieren, und der Aufrufer hat sie vorher mit readShare()
 * geprueft: hier steht also kein ungepruefter Code aus dem Browser. */
const watch = new Map(); // shareId -> Set(userId)

function addWatch(shareId, userId) {
  if (!watch.has(shareId)) watch.set(shareId, new Set());
  watch.get(shareId).add(userId);
}

function removeWatch(shareId, userId) {
  // Ein Nutzer bleibt registriert, solange ein weiterer Tab/Client desselben
  // Nutzers die Freigabe offen hat. drop() entfernt den aktuellen Client davor.
  if ([...clients].some((c) => c.alive && c.shareId === shareId && c.userId === userId)) return;
  const s = watch.get(shareId);
  if (s) { s.delete(userId); if (!s.size) watch.delete(shareId); }
}

/* Alle angemeldeten Nutzer, die diese Freigabe offen haben. */
function notifyShare(shareId, userId, row, sender, session) {
  const watchers = watch.get(shareId);
  if (!watchers || !watchers.size) return;
  if (!row || row.shareId !== shareId) {
    for (const u of watchers) notify(u, ['share_events'], shareId, sender, session);
    return;
  }
  let skip = pageId(sender);
  if (skip && [...clients].some((c) => c.userId === userId && c.session === session &&
      c.shareId === shareId && c.page !== skip)) skip = null;
  const payload = JSON.stringify({ ...row, senderClient: row.senderClient || '' });
  for (const c of [...clients]) {
    if (!c.alive || !watchers.has(c.userId) || c.shareId !== shareId || (skip && c.page === skip)) continue;
    try { c.res.write(`event: share-event\ndata: ${payload}\n\n`); }
    catch { drop(c); }
  }
}

/* Kennung einer geladenen Seite. Kommt ungeprueft aus dem Browser, dient nur
 * zum Weglassen des eigenen Echos und nie als Berechtigung. */
const pageId = (v) => (/^[0-9a-f]{32}$/.test(v) ? v : null);

function subscribe(res, userId, channels, shareId, page, session) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // Nginx/Tunnel duerfen den Strom nicht puffern
  });
  res.write('retry: 5000\n\n');

  const client = { res, userId, channels, shareId: shareId || null, page: pageId(page), session, alive: true, beat: null };
  clients.add(client);
  if (client.shareId) addWatch(client.shareId, userId);

  // Kommentarzeilen halten die Verbindung durch Proxys und Tunnel offen.
  const beat = setInterval(() => {
    if (!client.alive) return;
    try { res.write(': ping\n\n'); } catch { drop(client); }
  }, 25000);
  client.beat = beat;

  const cleanup = () => { clearInterval(beat); drop(client); };
  res.on('close', cleanup);
  res.on('error', cleanup);
}

function drop(client) {
  if (client.beat) { clearInterval(client.beat); client.beat = null; }
  client.alive = false;
  clients.delete(client);
  if (client.shareId) removeWatch(client.shareId, client.userId);
  try { client.res.end(); } catch { /* ignore */ }
}

/* An alle Clients eines Nutzers melden, auf denen der Kanal offen ist.
 * Fremde Nutzer werden nie erreicht - die Kanalzuordnung ist Teil des
 * subscribe-Aufrufs, nicht eine Filterung am Ende. Die Seite `sender` hat
 * selbst geschrieben und wird ausgelassen - ausser ein weiterer Tab derselben
 * Sitzung ist offen: Tabs teilen sich den Sync-Merkzettel im localStorage und
 * ueberschreiben sich ohne das Echo endlos gegenseitig. */
function notify(userId, channels, shareId, sender, session) {
  let skip = pageId(sender);
  if (skip && [...clients].some((c) => c.userId === userId && c.session === session && c.page !== skip)) skip = null;
  for (const c of [...clients]) {
    if (!c.alive || c.userId !== userId) continue;
    if (skip && c.page === skip) continue;
    if (shareId && c.shareId && c.shareId !== shareId) continue;
    if (!channels.some((ch) => c.channels.includes(ch) || c.channels.includes('*'))) continue;
    try {
      const payload = JSON.stringify({ channels, at: Date.now() });
      c.res.write(`event: change\ndata: ${payload}\n\n`);
    } catch {
      drop(c);
    }
  }
}

function disconnect(userId) {
  for (const c of [...clients]) if (c.userId === userId) drop(c);
}

const stats = () => ({ clients: clients.size, watching: watch.size });

const shutdown = () => { for (const c of [...clients]) drop(c); watch.clear(); };

module.exports = { subscribe, notify, notifyShare, disconnect, stats, shutdown };
