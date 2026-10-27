#!/usr/bin/env node
/* Federwerk – ChatGPT-Anbindung (Node-Seite).
 *
 * Bündelt die drei Module, die der lokale Host braucht:
 *   credentials  Ablage der Tokens (0600) + stabile ext_agent_host_id
 *   auth         OAuth/OIDC mit PKCE, dynamischer Registrierung, JWKS-Prüfung
 *   cards        Responses API: Bild -> Karteikarten
 *   host         Loopback-Server für Callback + lokale Browser-API
 */
'use strict';

module.exports = {
  credentials: require('./credentials'),
  auth: require('./auth'),
  cards: require('./cards'),
  host: require('./host'),
};