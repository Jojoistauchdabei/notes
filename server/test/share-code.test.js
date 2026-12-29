'use strict';
/* Der Freigabe-Code ist eine Vereinbarung zwischen Server und Client.
 *
 * js/liveshare.js prueft ihn gegen /^s[a-z0-9]{11}$/. Ein Server-Code mit
 * Grossbuchstaben oder mit '-' und '_' aus base64url wird dort als
 * "shareId ungueltig" verworfen - und weil der Sendeweg seinen Fehler mit
 * .catch(() => null) schluckt, zeigt sich das nur daran, dass gar nichts
 * ankommt. Genau das ist passiert.
 *
 * Deshalb dieser Test: er erzeugt echte Codes und prueft sie mit der
 * Funktion des Clients.
 */

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'federwerk-code-'));
process.env.FW_DATA_DIR = TMP;
const db = require('../db.js');
const shares = require('../shares.js');
const { isValidShareCode } = require('../../js/liveshare.js');

test.after(() => { db.closeAll(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('der Client nimmt jeden erzeugten Code an', () => {
  for (let i = 0; i < 200; i++) {
    const { shareId } = shares.create('u_test', { bookId: 'b1' });
    assert.ok(isValidShareCode(shareId), shareId);
  }
});

test('Bytes ab 252 werden uebersprungen, sonst waeren a bis d haeufiger', (t) => {
  t.mock.method(crypto, 'randomBytes', () => Buffer.from([252, 253, 254, 255, ...Array(28).fill(251)]));
  assert.strictEqual(shares.create('u_test', { bookId: 'b1' }).shareId, 's' + '9'.repeat(11));
});
