'use strict';
/* PostHog Logs: ein eigener Logger fuer wenige, gezielt geschriebene Zeilen.
 *
 * Nur was ueber diese Funktion laeuft, geht an PostHog; console-Ausgaben und
 * journald bleiben unberuehrt. Nutzt den Client aus mcp-analytics.js, ohne
 * Client passiert nichts. Keine Nutzereingaben, Pfade oder Fehlertexte
 * uebergeben. Versand laeuft im Hintergrund, der Rest beim Herunterfahren.
 */

const { posthog } = require('./mcp-analytics.js');

function posthogLog(level, message, attributes) {
  if (!posthog) return;
  try {
    posthog.logger[level](message, attributes);
  } catch (error) {
    console.warn('[federwerk] PostHog Logs:', error && error.message);
  }
}

module.exports = { posthogLog };
