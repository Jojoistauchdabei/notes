'use strict';
/* Koppelt die Ereignisarten von Server und Client.
 *
 * Der Client sendet "stroke-add", "text-upsert", "sync-chunk". Der Server
 * hatte zuerst "stroke", "text", "sync" - geraten statt gelesen. Neun von
 * elf Arten fielen durch: mit 400 "Unbekannte Ereignisart" abgewiesen, also
 * waeren zwei Geraete beim echten Teilen still auseinandergegangen.
 *
 * Dieser Test vergleicht die Liste aus js/liveshare.js mit der des Servers. Laeuft auf beiden Seiten ueber dieselben Dateien, ist das die
 * einfachste Form einer gemeinsamen Vereinbarung, die man nicht mehr
 * vergessen kann - anders als ein Kommentar.
 */

const test = require('node:test');
const assert = require('node:assert');

test('Server kennt genau die Ereignisarten, die der Client sendet', () => {
  assert.deepStrictEqual(
    [...require('../shares.js').KINDS].sort(),
    [...require('../../js/liveshare.js').KINDS].sort()
  );
});
