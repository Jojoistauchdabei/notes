#!/usr/bin/env node
/* Federwerk – Karteikarten aus einem Bild (Responses API, ChatGPT-Plan).
 *
 * Bild -> JSON-Karten. Wichtig ist nicht nur die Anfrage, sondern was danach
 * passiert: die Modellantwort landet im Deck des Nutzers. Deshalb
 *   - JSON-Schema erzwingen (strict), statt auf Fließtext zu hoffen,
 *   - die Antwort trotzdem defensiv parsen (Markdown-Fence, Vorwort),
 *   - jede Karte einzeln validieren und begrenzen, statt sie blind zu übernehmen.
 *
 * Das Bild wird als data:URL mitgeschickt, damit keine Datei übertragen oder
 * zwischengespeichert werden muss. Große Bilder werden vorher herunterskaliert
 * – das spielt Tokens und Bandbreite.
 */
'use strict';

const { API_BASE } = require('./auth');

const DEFAULT_MODEL = 'gpt-5';
const MAX_CARDS = 40;
const MAX_SIDE_CHARS = 2000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/* JSON-Schema für die Antwort: genau die Felder, die das Kartenmodell kennt. */
function cardsSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['cards'],
    properties: {
      cards: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['front', 'back'],
          properties: {
            front: { type: 'string', description: 'Frage oder Begriff, knapp formuliert.' },
            back: { type: 'string', description: 'Antwort oder Definition, knapp formuliert.' },
          },
        },
      },
    },
  };
}

function buildPrompt(opts) {
  const o = opts || {};
  const n = Math.max(1, Math.min(MAX_CARDS, Number(o.maxCards) || 12));
  const lang = String(o.language || 'Deutsch').slice(0, 40);
  return [
    `Erstelle aus diesem Lernmaterial Karteikarten auf ${lang}.`,
    `Höchstens ${n} Karten, aber nur so viele, wie das Material wirklich hergibt –`,
    'lieber weniger als vollständig erfundene.',
    '',
    'Regeln:',
    '- Eine Karte testet genau einen Fakt. Keine Sammelkarten mit Stichwortlisten.',
    '- Die Vorderseite nennt den Begriff oder stellt die Frage, die Antwort folgt ihr.',
    '- Inhalt exakt aus dem Bild übernehmen, nichts hinzuerfinden, nichts zusammenfassen,',
    '  was nicht dasteht. Bei unleserlichen Stellen einfach andere Karten wählen.',
    '- Doppelte Karten weglassen.',
    '- Fließtext kurz halten: höchstens ca. 200 Zeichen je Seite.',
    '',
    'Antworte ausschließlich mit JSON in der vorgegebenen Struktur.',
  ].join('\n');
}

/* ---------- Antwort auswerten ---------- */

/* Modellantworten enthalten je nach Modell trotz Schema-Vorgabe einen
 * Markdown-Fence oder einen Vorspann. Wir suchen das erste vollständige
 * JSON-Objekt statt blind JSON.parse auf den ganzen Text anzuwenden. */
function extractJson(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidates = [];
  if (fenced) candidates.push(fenced[1].trim());
  candidates.push(raw);
  // Erst nach dem ersten '{' suchen – Vorwort wie "Hier sind die Karten:" ignorieren.
  const start = raw.indexOf('{');
  if (start > 0) candidates.push(raw.slice(start));
  for (const c of candidates) {
    // Erst der Kandidat als Ganzes: nur so gelingt eine nackte Liste
    // `[{"front":…}]`, deren abschließende `]` beim Abschneiden verlorenginge.
    try { return JSON.parse(c); } catch { /* vielleicht doch nicht rein */ }
    const end = c.lastIndexOf('}');
    if (end <= 0) continue;
    try { return JSON.parse(c.slice(0, end + 1)); } catch { /* nächster Versuch */ }
  }
  return null;
}

/* Steuerzeichen entfernen, die das Deck-Format nicht verträgt, und längen
 * begrenzen. HTML bleibt erlaubt (Rich-Text light), `<script>` nicht. */
function cleanSide(value) {
  let s = String(value == null ? '' : value)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/<\s*script[\s\S]*?<\s*\/\s*script\s*>/gi, '')
    .trim();
  if (s.length > MAX_SIDE_CHARS) s = s.slice(0, MAX_SIDE_CHARS).trim();
  return s;
}

/* Modellantwort -> nutzbare Karten. Verwirft leere, zu lange und exakte
 * Duplikate; deckelt die Anzahl. Wirft NICHT bei Müll, sondern meldet es. */
function parseCards(text, opts) {
  const o = opts || {};
  const limit = Math.max(1, Math.min(MAX_CARDS, Number(o.maxCards) || MAX_CARDS));
  const json = extractJson(text);
  if (!json) return { ok: false, reason: 'Antwort enthielt kein gültiges JSON', cards: [] };
  const list = Array.isArray(json) ? json : (Array.isArray(json.cards) ? json.cards : null);
  if (!list) return { ok: false, reason: 'JSON ohne "cards"-Liste', cards: [] };

  const seen = new Set();
  const cards = [];
  let skipped = 0;
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') { skipped++; continue; }
    const front = cleanSide(raw.front);
    const back = cleanSide(raw.back);
    if (!front || !back) { skipped++; continue; }
    const key = (front + '\u0000' + back).toLowerCase();
    if (seen.has(key)) { skipped++; continue; }
    seen.add(key);
    cards.push({ front, back });
    if (cards.length >= limit) break;
  }
  if (!cards.length) {
    return { ok: false, reason: 'Keine brauchbare Karte in der Antwort', cards: [], skipped };
  }
  return { ok: true, cards, skipped, dropped: Math.max(0, list.length - cards.length) };
}

/* ---------- Bild vorbereiten ---------- */

/* data:URL aus Buffer+MIME. Nur die Formate, die die API annimmt. */
const ALLOWED_IMAGE = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function imageDataUrl(buffer, mime) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  const type = String(mime || 'image/png').toLowerCase().split(';')[0].trim();
  if (!ALLOWED_IMAGE.has(type)) {
    throw new Error(`Bildformat ${type} wird nicht unterstützt (erlaubt: ${[...ALLOWED_IMAGE].join(', ')})`);
  }
  if (!buf.length) throw new Error('Leeres Bild');
  if (buf.length > MAX_IMAGE_BYTES) {
    throw new Error(`Bild zu groß (${Math.round(buf.length / 1024 / 1024)} MB, erlaubt ${MAX_IMAGE_BYTES / 1024 / 1024} MB)`);
  }
  return `data:${type};base64,${buf.toString('base64')}`;
}

/* ---------- Anfrage an die Responses API ---------- */

/* Text aus der SSE- bzw. JSON-Antwort ziehen. Die Responses API liefert
 * entweder `output_text` (JSON-Antwort) oder einen Strom aus
 * `response.output_text.delta`-Ereignissen. */
function collectText(body) {
  if (!body) return '';
  if (typeof body === 'string') {
    // Erst als JSON probieren, sonst als SSE-Ereignisstrom.
    try { return collectText(JSON.parse(body)); } catch { /* SSE */ }
    let out = '';
    for (const line of body.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const payload = t.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const ev = JSON.parse(payload);
        const d = ev && ev.delta != null ? ev.delta : (ev && ev.text);
        if (typeof d === 'string') out += d;
      } catch { /* Teilfragment */ }
    }
    return out;
  }
  if (typeof body.output_text === 'string' && body.output_text) return body.output_text;
  if (typeof body.text === 'string' && body.text) return body.text;
  const out = Array.isArray(body.output) ? body.output : [];
  let acc = '';
  for (const item of out) {
    for (const c of (item && item.content) || []) {
      if (typeof c.text === 'string') acc += c.text;
    }
  }
  return acc;
}

/* Karten aus einem Bild erzeugen. Wirft bei Netz-/API-Fehlern, damit der
 * Host eine klare Meldung bekommt. */
async function cardsFromImage(opts) {
  const o = opts || {};
  if (!o.accessToken) throw new Error('kein Zugriffstoken – bitte anmelden');
  if (!o.imageDataUrl) throw new Error('kein Bild übergeben');
  const model = String(o.model || DEFAULT_MODEL);
  const fetchImpl = o.fetchImpl || fetch;
  // Überschreibbar für Gateways/Proxies; Standard ist die offizielle API.
  const apiBase = String(o.apiBase || API_BASE).replace(/\/+$/, '');

  const payload = {
    model,
    input: [{
      role: 'user',
      content: [
        { type: 'input_text', text: buildPrompt(o) },
        { type: 'input_image', image_url: o.imageDataUrl },
      ],
    }],
    text: { format: { type: 'json_schema', name: 'cards', schema: cardsSchema(), strict: true } },
  };

  const res = await fetchImpl(`${apiBase}/responses`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${o.accessToken}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const raw = await res.text().catch(() => '');
  let body = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
  if (!res.ok) {
    const msg = (body && body.error && (body.error.message || body.error.code))
      || (body && body.message) || raw.slice(0, 300) || 'unbekannt';
    const err = new Error(`Responses API ${res.status}: ${msg}`);
    err.status = res.status;
    if (res.status === 401) err.hint = 'Zugriff abgelaufen oder widerrufen – bitte neu anmelden.';
    if (res.status === 429) err.hint = 'Nutzungslimit erreicht – ChatGPT-Einstellungen → Nutzung prüfen.';
    throw err;
  }
  const text = collectText(body == null ? raw : body);
  const parsed = parseCards(text, { maxCards: o.maxCards });
  if (!parsed.ok) {
    const err = new Error(`Antwort nicht auswertbar: ${parsed.reason}`);
    err.raw = text.slice(0, 400);
    throw err;
  }
  return { cards: parsed.cards, skipped: parsed.skipped, dropped: parsed.dropped, model };
}

/* Modelle der Verbindung auflisten (Diagnose + Auswahl im UI). */
async function listModels(accessToken, fetchImpl = fetch, apiBase = API_BASE) {
  const res = await fetchImpl(`${String(apiBase).replace(/\/+$/, '')}/models`, {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
  });
  const raw = await res.text().catch(() => '');
  let body = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
  if (!res.ok) return { ok: false, reason: `Modelle abrufbar: ${res.status}`, models: [] };
  const list = Array.isArray(body && body.data) ? body.data : [];
  return {
    ok: true,
    models: list.map((m) => String(m && m.id)).filter(Boolean).sort(),
  };
}

module.exports = {
  API_BASE,
  DEFAULT_MODEL,
  MAX_CARDS,
  MAX_SIDE_CHARS,
  MAX_IMAGE_BYTES,
  ALLOWED_IMAGE,
  cardsSchema,
  buildPrompt,
  extractJson,
  cleanSide,
  parseCards,
  imageDataUrl,
  collectText,
  cardsFromImage,
  listModels,
};