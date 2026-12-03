/* Federwerk: LLM adapter (OpenAI-compatible) for DeepSeek and others.
 *
 * No dependencies; fetch is injectable; baseUrl/apiKey/model are injectable
 * or env-configurable. Uses the global fetch (node:http underneath) — no
 * external network packages.
 */

export const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1';
export const DEFAULT_MODEL = 'deepseek-chat';

export interface LlmMessage { role?: string; content?: string }
export interface LlmAskOptions { temperature?: number; maxTokens?: number }
export interface LlmResult { content: string; model: string; usage: unknown }

export interface LlmFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}
export type LlmFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<LlmFetchResponse>;

export interface LlmOptions {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  fetchImpl?: LlmFetch;
}

export interface Llm { baseUrl: string; model: string; ask(messages: LlmMessage[], opts?: LlmAskOptions): Promise<LlmResult> }

export function createLlm(opts?: LlmOptions): Llm {
  const o = opts || {};
  const baseUrl = String(o.baseUrl || process.env.DEEPSEEK_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const apiKey = o.apiKey || process.env.DEEPSEEK_API_KEY || '';
  const model = String(o.model || process.env.DEEPSEEK_MODEL || DEFAULT_MODEL);
  const fetchImpl: LlmFetch | null = o.fetchImpl
    || (typeof fetch === 'function' ? (fetch.bind(globalThis) as unknown as LlmFetch) : null);
  if (!fetchImpl) {
    const e = new Error('LLM-Adapter: kein fetch verfuegbar') as Error & { status?: number };
    e.status = 500;
    throw e;
  }
  const doFetch: LlmFetch = fetchImpl;

  async function ask(messages: LlmMessage[], askOpts?: LlmAskOptions): Promise<LlmResult> {
    const ao = askOpts || {};
    const body = {
      model,
      messages: (Array.isArray(messages) ? messages : []).map((m) => ({
        role: m && m.role ? String(m.role) : 'user',
        content: String((m && m.content) || ''),
      })),
      temperature: typeof ao.temperature === 'number' ? ao.temperature : 0.2,
      max_tokens: typeof ao.maxTokens === 'number' ? ao.maxTokens : 2000,
    };
    const r = await doFetch(baseUrl.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}),
      },
      body: JSON.stringify(body),
    });
    let data: unknown = null;
    try { data = await r.json(); } catch { data = null; }
    if (!r.ok) {
      const d = data as { error?: { message?: string } | string } | null;
      const msg = (d && d.error && (typeof d.error === 'string' ? d.error : (d.error.message || String(d.error)))) || ('HTTP ' + r.status);
      const e = new Error('LLM-Anfrage fehlgeschlagen: ' + msg) as Error & { status?: number };
      e.status = r.status;
      throw e;
    }
    const d = data as { choices?: Array<{ message?: { content?: string } }>; usage?: unknown } | null;
    const content = (d && d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '';
    const usage = (d && d.usage) || null;
    return { content: String(content || ''), model, usage };
  }

  return { baseUrl, model, ask };
}

/* LLM response -> cards. Models return a bare array, a {cards:[...]} object,
 * or prose with JSON / fenced block. */
export interface RawCard { front: string; back: string }

export function parseCards(text: unknown): RawCard[] {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const candidates: string[] = [];
  if (raw[0] === '[' || raw[0] === '{') candidates.push(raw);
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fenced && fenced[1]) candidates.push(fenced[1].trim());
  const openObj = raw.indexOf('{');
  const closeObj = raw.lastIndexOf('}');
  if (openObj >= 0 && closeObj > openObj) candidates.push(raw.slice(openObj, closeObj + 1));
  const openArr = raw.indexOf('[');
  const closeArr = raw.lastIndexOf(']');
  if (openArr >= 0 && closeArr > openArr) candidates.push(raw.slice(openArr, closeArr + 1));

  for (const candidate of candidates) {
    let parsed: unknown;
    try { parsed = JSON.parse(candidate); } catch { continue; }
    const p = parsed as { cards?: unknown; flashcards?: unknown } | unknown[];
    const arr = Array.isArray(p) ? p : (p && (p.cards || p.flashcards));
    if (!Array.isArray(arr)) continue;
    const out: RawCard[] = [];
    for (const c of arr) {
      if (!c || typeof c !== 'object') continue;
      const card = c as Record<string, unknown>;
      const front = String(card.front || card.frontText || card.question || '').trim();
      const back = String(card.back || card.backText || card.answer || '').trim();
      if (!front && !back) continue;
      out.push({ front, back });
    }
    if (out.length) return out;
  }
  return [];
}
