'use strict';
/* PostHog AI Observability (manuelle Erfassung) fuer die LLM-Aufrufe des Servers.
 *
 * Nutzt den PostHog-Client aus mcp-analytics.js. Ohne Client passiert nichts.
 * Nur Messwerte: Prompts und Antworten enthalten Notizen und bleiben hier.
 * Auch das Konto wird nicht genannt, denn der Server kennt die Zustimmung aus
 * dem Browser nicht. Analytics darf keinen Aufruf scheitern lassen.
 */

const crypto = require('crypto');
const { finished } = require('stream');
const { StringDecoder } = require('string_decoder');
const { posthog } = require('./mcp-analytics.js');

const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;
const safeId = (value) => (typeof value === 'string' && SAFE_ID.test(value) ? value : null);

function providerOf(baseUrl) {
  let host = '';
  try { host = new URL(baseUrl).hostname; } catch { return 'unknown'; }
  const known = ['openrouter', 'deepseek', 'openai'].find((name) => host.includes(name));
  return known || host;
}

function captureGeneration(g) {
  if (!posthog) return;
  try {
    const event = {
      distinctId: 'server',
      event: '$ai_generation',
      properties: {
        $ai_trace_id: crypto.randomUUID(),
        $ai_session_id: safeId(g.sessionId),
        $ai_span_name: g.spanName,
        $ai_provider: g.provider,
        $ai_model: g.model,
        $ai_base_url: g.baseUrl,
        $ai_input_tokens: g.inputTokens,
        $ai_output_tokens: g.outputTokens,
        $ai_cache_read_input_tokens: g.cachedTokens,
        $ai_latency: (Date.now() - g.startedAt) / 1000,
        $ai_time_to_first_token: g.firstTokenAt ? (g.firstTokenAt - g.startedAt) / 1000 : undefined,
        $ai_stream: !!g.stream,
        $ai_http_status: g.httpStatus,
        $ai_is_error: !!g.error,
        $ai_error: g.error,
        $process_person_profile: false,
      },
    };
    (posthog.captureAi || posthog.capture).call(posthog, event);
  } catch (error) {
    console.warn('[federwerk] PostHog AI:', error && error.message);
  }
}

/* Liest eine SSE-Antwort im Chat-Completions-Format mit, ohne sie zu aendern. */
function observeChatStream(stream, generation) {
  if (!posthog) return;
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let model = generation.model;
  let usage;
  stream.on('data', (chunk) => {
    buffer += decoder.write(chunk);
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      let data;
      try { data = JSON.parse(line.slice(5)); } catch { continue; }
      if (!data) continue;
      if (data.model) model = data.model;
      if (data.usage) usage = data.usage;
      const delta = data.choices?.[0]?.delta?.content;
      if (typeof delta === 'string' && delta) {
        generation.firstTokenAt ||= Date.now();
      }
    }
  });
  finished(stream, (error) => captureGeneration({
    ...generation,
    model,
    stream: true,
    inputTokens: usage?.prompt_tokens,
    outputTokens: usage?.completion_tokens,
    error: error ? 'Stream abgebrochen' : undefined,
  }));
}

/* Verbrauch und Modell aus dem SSE-Text der Responses-API. */
function responsesResult(raw) {
  for (const line of String(raw).split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    try {
      const event = JSON.parse(line.slice(5));
      if (event.type !== 'response.completed') continue;
      const usage = event.response?.usage;
      return {
        model: event.response?.model,
        inputTokens: usage?.input_tokens,
        outputTokens: usage?.output_tokens,
        cachedTokens: usage?.input_tokens_details?.cached_tokens,
      };
    } catch { /* unlesbare Zeile */ }
  }
  return {};
}

/* fetch-Ersatz fuer createLlm() aus mcpserver/llm.js (Chat Completions, ohne
 * Streaming). undefined, wenn PostHog aus ist: dann gilt das normale fetch. */
function tracedFetch({ spanName }) {
  if (!posthog) return undefined;
  return async (url, init) => {
    const startedAt = Date.now();
    let request = {};
    try { request = JSON.parse(init.body); } catch { /* ohne Eingabe erfassen */ }
    const baseUrl = String(url).replace(/\/chat\/completions$/, '');
    const generation = {
      spanName, startedAt, baseUrl,
      provider: providerOf(baseUrl), model: request.model,
    };
    let response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      captureGeneration({ ...generation, error: 'KI-Backend nicht erreichbar' });
      throw error;
    }
    const done = (data) => captureGeneration({
      ...generation,
      model: data?.model || generation.model,
      inputTokens: data?.usage?.prompt_tokens,
      outputTokens: data?.usage?.completion_tokens,
      httpStatus: response.status,
      error: response.ok ? undefined : 'HTTP ' + response.status,
    });
    // Nicht abwarten: die Kopie wird nebenher gelesen.
    try { response.clone().json().then(done, () => done()); } catch { done(); }
    return response;
  };
}

module.exports = { captureGeneration, observeChatStream, responsesResult, providerOf, tracedFetch };
