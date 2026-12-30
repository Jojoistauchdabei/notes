'use strict';
/* PostHog MCP analytics fuer die Route /api/mcp.
 *
 * Der JSON-RPC-Kern (mcpserver/index.js) bleibt unberuehrt. Ohne
 * Konfiguration oder ohne installiertes Paket laeuft jede Anfrage
 * unveraendert durch. Argumente und Antworten der Tools werden bewusst
 * NICHT uebertragen: sie enthalten Notizinhalte der Nutzer. Dasselbe gilt fuer
 * das Konto: der Server kennt die Zustimmung aus dem Browser nicht.
 */

function createClient() {
  const token = process.env.FW_POSTHOG_PROJECT_TOKEN;
  const host = process.env.FW_POSTHOG_HOST;
  if (!token || !host) {
    const missing = !token ? 'FW_POSTHOG_PROJECT_TOKEN' : 'FW_POSTHOG_HOST';
    if (process.env.NODE_ENV !== 'production') {
      console.warn(`${missing} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${missing} is configured`);
    }
    return null;
  }
  try {
    const { PostHogMCP } = require('@posthog/mcp');
    // logs: Dienstname fuer PostHog Logs (siehe posthog-logs.js).
    return new PostHogMCP(token, { host, enableExceptionAutocapture: false, logs: { serviceName: 'federwerk-server' } });
  } catch (error) {
    console.warn('[federwerk] PostHog MCP analytics aus:', error && error.message);
    return null;
  }
}

const posthog = createClient();

// Analytics darf eine MCP-Anfrage nie scheitern lassen.
function safe(fn) {
  try {
    return fn();
  } catch (error) {
    console.warn('[federwerk] PostHog MCP:', error && error.message);
    return undefined;
  }
}

/**
 * Fuehrt eine JSON-RPC-Anfrage ueber `handle` aus und zeichnet sie auf.
 */
async function handleMcpRequest(handle, body, { headers = {} } = {}) {
  const method = body && body.jsonrpc === '2.0' ? body.method : null;
  if (!posthog || !['initialize', 'tools/list', 'tools/call'].includes(method)) return handle(body);

  const params = body.params || {};
  const protocolVersion = headers['mcp-protocol-version']
    || (method === 'initialize' ? params.protocolVersion : undefined);
  const common = {
    distinctId: 'server',
    protocolVersion,
    requestMeta: params._meta,
    clientUserAgent: headers['user-agent'],
  };

  if (method === 'initialize') {
    const response = await handle(body);
    if (protocolVersion !== '2026-07-28') {
      safe(() => posthog.captureInitialize({
        ...common,
        clientName: params.clientInfo && params.clientInfo.name,
        clientVersion: params.clientInfo && params.clientInfo.version,
      }));
    }
    return response;
  }

  if (method === 'tools/list') {
    const response = await handle(body);
    const tools = response && response.result && response.result.tools;
    if (!tools) return response;
    const prepared = safe(() => posthog.prepareToolList(tools));
    safe(() => posthog.captureToolsList({ ...common, toolNames: tools.map((t) => t.name) }));
    return prepared ? { ...response, result: { ...response.result, tools: prepared } } : response;
  }

  // tools/call: das unveraenderte Schema entscheidet, welche Argumente von
  // PostHog stammen und vor dem Handler entfernt werden.
  const listed = await handle({ jsonrpc: '2.0', id: 0, method: 'tools/list' });
  const originalTool = listed.result.tools.find((t) => t.name === params.name);
  const prepared = safe(() => posthog.prepareToolCall(params.name, params.arguments, {
    originalTool,
    requestMeta: params._meta,
  }));
  if (!prepared) return handle(body);

  const start = Date.now();
  const response = await handle({ ...body, params: { ...params, arguments: prepared.args } });
  const durationMs = Date.now() - start;

  const failure = response.error ? response.error.message : null;
  const result = response.result || { content: [{ type: 'text', text: failure }], isError: true };
  const final = safe(() => posthog.prepareToolResult(result, prepared));
  const isError = Boolean(failure || result.isError);

  safe(() => posthog.captureToolCall({
    ...common,
    toolName: String(params.name),
    llmModel: prepared.llmModel,
    llmModelSource: prepared.llmModelSource,
    durationMs,
    isError,
    error: failure ? new Error('MCP tool failed') : undefined,
    sessionId: final && final.sessionId,
    conversationId: final && final.conversationId,
  }));

  return response.result && final ? { ...response, result: final.result } : response;
}

// Sendet die Warteschlange; wartet hoechstens `timeoutMs`.
async function shutdownAnalytics(timeoutMs = 2000) {
  if (!posthog) return;
  try {
    await posthog.shutdown(timeoutMs);
  } catch (error) {
    console.warn('[federwerk] PostHog MCP:', error && error.message);
  }
}

module.exports = { posthog, handleMcpRequest, shutdownAnalytics };
