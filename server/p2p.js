'use strict';

const crypto = require('node:crypto');
const db = require('./db.js');
const auth = require('./auth.js');

// Only random challenges travel over WebRTC. The corresponding session
// hashes stay here. Restarting the process invalidates every pairing.
const tickets = new Map();
const fingerprint = /^[0-9A-F]{64}$/;
function deny() {
  throw Object.assign(new Error('P2P-Paarung abgelehnt.'), { status: 403 });
}

function pair(token, body) {
  const user = auth.resolve(token);
  if (!user || !body) deny();
  const session = crypto.createHash('sha256').update(token).digest('hex');
  const now = Date.now();
  for (const [id, entry] of tickets) if (entry.until <= now) tickets.delete(id);
  const { action, role, local, remote, mine, peer } = body;
  if (action === 'issue') {
    if (!['offer', 'answer'].includes(role) || typeof local !== 'string' || typeof remote !== 'string'
        || !fingerprint.test(local) || !fingerprint.test(remote) || local === remote
        || tickets.size >= 4096 || [...tickets.values()].filter(t => t.session === session).length >= 16) deny();
    const challenge = crypto.randomBytes(32).toString('base64url');
    tickets.set(challenge, { session, user: user.id, role, local, remote, until: now + 30000 });
    return { challenge };
  }
  const a = tickets.get(mine);
  const b = tickets.get(peer);
  if (!a || !b || a.session !== session || b.session === session || a.user !== user.id
      || b.user !== user.id || a.role === b.role || a.local !== b.remote || a.remote !== b.local
      || !db.auth().prepare('SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?')
        .get(b.session, user.id, now)) deny();

  // Each browser must answer the other's challenge using its own cookie.
  // Reserve both halves atomically, then require reciprocal confirmation.
  if (action === 'confirm') {
    if (a.confirmed || (a.peer && a.peer !== peer) || (b.peer && b.peer !== mine)) deny();
    a.peer = peer;
    b.peer = mine;
    a.confirmed = true;
  } else if (action === 'check') {
    if (!a.confirmed || !b.confirmed || a.peer !== peer || b.peer !== mine) deny();
    // Renew only this side. A disconnected peer cannot be kept alive by us.
    a.until = now + 30000;
  } else deny();
  return { ok: true, userId: user.id };
}

module.exports = { pair };
