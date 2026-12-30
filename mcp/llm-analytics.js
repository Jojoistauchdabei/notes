'use strict';
/* PostHog AI Observability (manuelle Erfassung) fuer die Appwrite Function.
 *
 * Ohne Dependencies: die Generation geht per HTTP an PostHog. Ohne
 * FW_POSTHOG_PROJECT_TOKEN und FW_POSTHOG_HOST passiert nichts. Nur
 * Messwerte: Prompts, Antworten und Konto bleiben hier. Analytics darf keinen
 * Aufruf scheitern lassen.
 */

const crypto = require('node:crypto');

const SEND_TIMEOUT_MS = 2000;
let warned = false;

function config() {
  const token = process.env.FW_POSTHOG_PROJECT_TOKEN;
  const host = String(process.env.FW_POSTHOG_HOST || '').replace(/\/+$/, '');
  if (token && host) return { token, host };
  if (!warned && process.env.NODE_ENV !== 'production') {
    warned = true;
    const missing = !token ? 'FW_POSTHOG_PROJECT_TOKEN' : 'FW_POSTHOG_HOST';
    console.warn(`${missing} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${missing} is configured`);
  }
  return null;
}

function providerOf(baseUrl) {
  let host = '';
  try { host = new URL(baseUrl).hostname; } catch { return 'unknown'; }
  return ['openrouter', 'deepseek', 'openai'].find((name) => host.includes(name)) || host;
}

async function send({ token, host }, properties) {
  try {
    await fetch(host + '/i/v0/e/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: token,
        event: '$ai_generation',
        distinct_id: 'server',
        properties: { ...properties, $process_person_profile: false },
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch (error) {
    console.warn('[federwerk] PostHog AI:', error && error.message);
  }
}

/* fetch-Ersatz fuer createLlm(). undefined, wenn PostHog aus ist. Die Function
 * kann nach der Antwort angehalten werden, daher wird das Senden abgewartet. */
function tracedFetch({ spanName }) {
  const posthog = config();
  if (!posthog) return undefined;
  return async (url, init) => {
    const startedAt = Date.now();
    let request = {};
    try { request = JSON.parse(init.body); } catch { /* ohne Eingabe erfassen */ }
    const baseUrl = String(url).replace(/\/chat\/completions$/, '');
    const record = (data, status, error) => {
      return send(posthog, {
        $ai_trace_id: crypto.randomUUID(),
        $ai_span_name: spanName,
        $ai_provider: providerOf(baseUrl),
        $ai_model: data?.model || request.model,
        $ai_base_url: baseUrl,
        $ai_input_tokens: data?.usage?.prompt_tokens,
        $ai_output_tokens: data?.usage?.completion_tokens,
        $ai_latency: (Date.now() - startedAt) / 1000,
        $ai_http_status: status,
        $ai_is_error: !!error,
        $ai_error: error,
      });
    };
    let response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      await record(null, undefined, 'KI-Backend nicht erreichbar');
      throw error;
    }
    let data = null;
    try { data = await response.clone().json(); } catch { /* keine JSON-Antwort */ }
    await record(data, response.status, response.ok ? undefined : 'HTTP ' + response.status);
    return response;
  };
}

module.exports = { tracedFetch };
