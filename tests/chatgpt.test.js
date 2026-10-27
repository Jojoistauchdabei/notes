'use strict';
/* Federwerk – "Sign in with ChatGPT" (Node-Seite).
 *
 * Deckt den kompletten Weg ab: PKCE/Autorisierungs-URL, Token-Tausch,
 * ID-Token-Prüfung gegen ein echtes RSA-Schlüsselpaar, Credentials-Ablage
 * (Dateirechte!), Bild→Karten über eine gemockte Responses API und die
 * Absicherung des Loopback-Servers.
 */
const { describe, it, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const http = require('node:http');

const AUTH = require('../chatgpt/auth.js');
const CARDS = require('../chatgpt/cards.js');
const HOST = require('../chatgpt/host.js');

// Credentials in ein Wegwerf-Verzeichnis legen, nie ins echte ~/.config.
const CFG = fs.mkdtempSync(path.join(os.tmpdir(), 'federwerk-cg-'));
process.env.FEDERWERK_CONFIG_DIR = CFG;
const STORE = require('../chatgpt/credentials.js');

const ISSUER = 'https://auth.openai.test';
const API = 'https://api.openai.test/v1';

/* ---------- Krypto-Helfer: echte Signatur statt Attrappe ---------- */

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'test-key-1';
const JWKS = { keys: [Object.assign(publicKey.export({ format: 'jwk' }), { kid: KID, use: 'sig', alg: 'RS256' })] };

function b64u(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function signIdToken(claims, header) {
  const h = b64u(JSON.stringify(Object.assign({ alg: 'RS256', typ: 'JWT', kid: KID }, header || {})));
  const p = b64u(JSON.stringify(claims));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey);
  return `${h}.${p}.${b64u(sig)}`;
}
function signWithOtherKey(claims) {
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const h = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID }));
  const p = b64u(JSON.stringify(claims));
  return `${h}.${p}.${b64u(crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), other))}`;
}

/* ---------- Mock-Netz ---------- */

function mockFetch(cfg) {
  return async (url, init) => {
    const u = String(url);
    const o = cfg[u] || cfg[u.split('?')[0]];
    if (!o) {
      return { ok: false, status: 404, text: async () => 'not mocked: ' + u, json: async () => ({}) };
    }
    // Funktionszweig genauso normalisieren wie den Objektzweig, damit beide
    // ein text()/json() liefern.
    const raw = typeof o === 'function' ? await o(init || {}) : o;
    const status = raw.status || 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (typeof raw.body === 'string' ? raw.body : JSON.stringify(raw.body || {})),
      json: async () => (typeof raw.body === 'string' ? JSON.parse(raw.body) : (raw.body || {})),
    };
  };
}

function baseMock(extra) {
  return Object.assign({
    [`${ISSUER}/.well-known/openid-configuration`]: {
      body: {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/api/accounts/authorize`,
        token_endpoint: `${ISSUER}/api/accounts/oauth/token`,
        jwks_uri: `${ISSUER}/.well-known/jwks.json`,
      },
    },
    [`${ISSUER}/.well-known/jwks.json`]: { body: JWKS },
  }, extra || {});
}

/* ---------- ID-Token ---------- */

function goodClaims(nonce) {
  return {
    iss: ISSUER,
    aud: 'oaiapp_testclient',
    sub: 'user-abc-123',
    email: 'jonas@beispiel.de',
    name: 'Jonas',
    exp: Math.floor(Date.now() / 1000) + 3600,
    nonce,
  };
}

/* ===================================================================== */

describe('chatgpt/credentials', () => {
  it('legt Config im überschriebenen Verzeichnis ab', () => {
    assert.equal(STORE.configDir(), CFG);
    assert.ok(STORE.credentialsPath().startsWith(CFG));
  });
  it('erzeugt die Host-ID einmal und stabil', () => {
    const a = STORE.loadHostId();
    const b = STORE.loadHostId();
    assert.match(a, /^urn:uuid:[0-9a-f-]{36}$/);
    assert.equal(a, b, 'Host-ID muss über Anmeldungen hinweg gleich bleiben');
  });
  it('schreibt Credentials mit 0600, Verzeichnis 0700', () => {
    STORE.saveCredentials({
      client_id: 'oaiapp_x', sub: 'u1', email: 'a@b.de', id_token: 'i',
      access_token: 'a', refresh_token: 'r', scopes: ['openid'], expires_at: 1,
    });
    const mode = fs.statSync(STORE.credentialsPath()).mode & 0o777;
    assert.equal(mode, 0o600, `erwartet 0600, war ${mode.toString(8)}`);
    const dmode = fs.statSync(CFG).mode & 0o777;
    assert.equal(dmode, 0o700, `erwartet 0700, war ${dmode.toString(8)}`);
  });
  it('publicStatus verrät niemals Tokenwerte', () => {
    STORE.saveCredentials({
      client_id: 'oaiapp_x', sub: 'u1', email: 'a@b.de', id_token: 'SECRET-ID',
      access_token: 'SECRET-ACC', refresh_token: 'SECRET-REF',
      scopes: ['openid', 'chatgpt.tokens.use.direct'], expires_at: 5,
    });
    const s = STORE.publicStatus(STORE.loadCredentials());
    const dumped = JSON.stringify(s);
    assert.ok(!dumped.includes('SECRET'), 'kein Token darf in der Statusauskunft stehen');
    assert.equal(s.connected, true);
    assert.equal(s.sharing, true);
    assert.equal(s.email, 'a@b.de');
  });
  it('sharing nur mit Plan-Scope', () => {
    STORE.saveCredentials({ client_id: 'c', sub: 'u', id_token: 'i', access_token: 'a', scopes: ['openid'] });
    assert.equal(STORE.publicStatus(STORE.loadCredentials()).sharing, false);
  });
  it('redact zeigt nur Länge, nicht den Rest', () => {
    const r = STORE.redact('abcdefghij');
    assert.match(r, /^abcd/, 'Präfix zur Zuordnung bleibt sichtbar');
    assert.ok(!r.includes('efghij'), 'der Rest des Tokens darf nicht durchscheinen');
    assert.match(r, /10 Zeichen/);
    assert.equal(STORE.redact(''), '(leer)');
  });
  it('überlebt kaputte und fehlende Dateien', () => {
    fs.writeFileSync(STORE.credentialsPath(), '{ kaputt');
    assert.equal(STORE.loadCredentials(), null);
    assert.equal(STORE.publicStatus(null).connected, false);
    assert.equal(STORE.loadCredentials(), null);
  });
});

describe('chatgpt/pkce + autorisierungs-url', () => {
  it('PKE liefert Verifier und S256-Challenge', () => {
    const p = AUTH.pkce();
    assert.ok(p.verifier.length >= 43);
    assert.equal(p.method, 'S256');
    const expect = b64u(crypto.createHash('sha256').update(p.verifier).digest());
    assert.equal(p.challenge, expect);
  });
  it('zwei PKCE-Paare sind verschieden', () => {
    assert.notEqual(AUTH.pkce().verifier, AUTH.pkce().verifier);
  });
  it('Erstregistrierung nutzt dynamic_agent_client + Hinweise', () => {
    const u = new URL(AUTH.buildAuthorizeUrl({
      discovery: { authorizationEndpoint: `${ISSUER}/api/accounts/authorize` },
      newRegistration: true, agentName: 'Federwerk', hostId: 'urn:uuid:h',
      redirectUri: 'http://127.0.0.1:1455/auth/callback', state: 'ST', nonce: 'NO',
      pkce: { challenge: 'CH', method: 'S256' },
    }));
    assert.equal(u.searchParams.get('client_id'), 'dynamic_agent_client');
    assert.equal(u.searchParams.get('agent_name_hint'), 'Federwerk');
    assert.equal(u.searchParams.get('ext_agent_host_id'), 'urn:uuid:h');
    assert.equal(u.searchParams.get('response_type'), 'code');
    assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(u.searchParams.get('code_challenge'), 'CH');
    assert.equal(u.searchParams.get('state'), 'ST');
    assert.equal(u.searchParams.get('nonce'), 'NO');
    assert.equal(u.searchParams.get('resource'), 'https://api.openai.com/v1');
  });
  it('Wiederverwendung sendet die bestehende client_id, keinen Hinweis', () => {
    const u = new URL(AUTH.buildAuthorizeUrl({
      discovery: { authorizationEndpoint: `${ISSUER}/api/accounts/authorize` },
      newRegistration: false, clientId: 'oaiapp_bestehend', agentName: 'Federwerk',
      hostId: 'urn:uuid:h', redirectUri: 'http://127.0.0.1:1455/auth/callback',
      state: 'S', nonce: 'N', pkce: { challenge: 'C' },
    }));
    assert.equal(u.searchParams.get('client_id'), 'oaiapp_bestehend');
    assert.equal(u.searchParams.get('agent_name_hint'), null, 'Hinweis nur bei Erstre Registrierung');
  });
  it('Scope enthält Identität UND Plan-Nutzung', () => {
    const u = new URL(AUTH.buildAuthorizeUrl({
      discovery: { authorizationEndpoint: `${ISSUER}/api/accounts/authorize` },
      newRegistration: true, hostId: 'h', redirectUri: 'r', state: 's', nonce: 'n',
      pkce: { challenge: 'c' },
    }));
    const sc = u.searchParams.get('scope').split(' ');
    for (const need of ['openid', 'profile', 'email', 'offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct']) {
      assert.ok(sc.includes(need), 'Scope fehlt: ' + need);
    }
  });
  it('ohne client_id wirft die Wiederverwendung', () => {
    assert.throws(() => AUTH.buildAuthorizeUrl({
      discovery: { authorizationEndpoint: 'x' }, newRegistration: false, state: 's', nonce: 'n',
      redirectUri: 'r', pkce: { challenge: 'c' },
    }), /client_id fehlt/);
  });
});

describe('chatgpt/id-token-pruefung', () => {
  const fetchImpl = mockFetch(baseMock());
  it('akzeptiert eine gültige Signatur', async () => {
    const nonce = 'NONCE-1';
    const claims = await AUTH.verifyIdToken({
      idToken: signIdToken(goodClaims(nonce)), jwksUri: `${ISSUER}/.well-known/jwks.json`,
      issuer: ISSUER, clientId: 'oaiapp_testclient', nonce, fetchImpl,
    });
    assert.equal(claims.sub, 'user-abc-123');
    assert.equal(claims.email, 'jonas@beispiel.de');
  });
  it('weist eine fremde Signatur ab', async () => {
    const nonce = 'N2';
    await assert.rejects(() => AUTH.verifyIdToken({
      idToken: signWithOtherKey(goodClaims(nonce)), jwksUri: `${ISSUER}/.well-known/jwks.json`,
      issuer: ISSUER, clientId: 'oaiapp_testclient', nonce, fetchImpl,
    }), /Signatur ungültig/);
  });
  it('weist ab, wenn der nonce nicht passt', async () => {
    await assert.rejects(() => AUTH.verifyIdToken({
      idToken: signIdToken(goodClaims('A')), jwksUri: `${ISSUER}/.well-known/jwks.json`,
      issuer: ISSUER, clientId: 'oaiapp_testclient', nonce: 'B', fetchImpl,
    }), /nonce stimmt nicht/);
  });
  it('weist ab, wenn die aud nicht zur client_id passt', async () => {
    await assert.rejects(() => AUTH.verifyIdToken({
      idToken: signIdToken(goodClaims('C')), jwksUri: `${ISSUER}/.well-known/jwks.json`,
      issuer: ISSUER, clientId: 'oaiapp_andere', nonce: 'C', fetchImpl,
    }), /aud passt nicht/);
  });
  it('weist ab, wenn der Aussteller fremd ist', async () => {
    await assert.rejects(() => AUTH.verifyIdToken({
      idToken: signIdToken(goodClaims('D')), jwksUri: `${ISSUER}/.well-known/jwks.json`,
      issuer: 'https://evil.test', clientId: 'oaiapp_testclient', nonce: 'D', fetchImpl,
    }), /falscher Aussteller/);
  });
  it('weist ein abgelaufenes Token ab', async () => {
    const c = goodClaims('E'); c.exp = Math.floor(Date.now() / 1000) - 60;
    await assert.rejects(() => AUTH.verifyIdToken({
      idToken: signIdToken(c), jwksUri: `${ISSUER}/.well-known/jwks.json`,
      issuer: ISSUER, clientId: 'oaiapp_testclient', nonce: 'E', fetchImpl,
    }), /abgelaufen/);
  });
  it('weist Nicht-JWT und fehlende Signaturen ab', async () => {
    await assert.rejects(() => AUTH.verifyIdToken({ idToken: '', fetchImpl }), /kein id_token/);
    await assert.rejects(() => AUTH.verifyIdToken({ idToken: 'a.b', fetchImpl }), /kein JWT/);
  });
  it('weist unbekannte Verfahren ab', async () => {
    await assert.rejects(() => AUTH.verifyIdToken({
      idToken: signIdToken(goodClaims('F'), { alg: 'none' }), fetchImpl,
      jwksUri: `${ISSUER}/.well-known/jwks.json`, issuer: ISSUER, clientId: 'oaiapp_testclient', nonce: 'F',
    }), /nicht unterstütztes Verfahren/);
  });
});

describe('chatgpt/token-tausch', () => {
  it('sendet grant, code, verifier und redirect_uri – ohne client_secret', async () => {
    let seen = null;
    const fetchImpl = mockFetch(baseMock({
      [`${ISSUER}/api/accounts/oauth/token`]: (init) => {
        seen = init.body;
        return { status: 200, body: { access_token: 'AT', refresh_token: 'RT', id_token: 'IT', scope: 'openid chatgpt.tokens.use.direct', expires_in: 3600 } };
      },
    }));
    const t = await AUTH.exchangeCode({
      discovery: await AUTH.discover(ISSUER, fetchImpl), code: 'CODE',
      verifier: 'VERIFIER', redirectUri: 'http://127.0.0.1:1455/auth/callback',
      issuedClientId: 'oaiapp_x', fetchImpl,
    });
    const p = new URLSearchParams(seen);
    assert.equal(p.get('grant_type'), 'authorization_code');
    assert.equal(p.get('code'), 'CODE');
    assert.equal(p.get('code_verifier'), 'VERIFIER');
    assert.equal(p.get('redirect_uri'), 'http://127.0.0.1:1455/auth/callback');
    assert.equal(p.get('resource'), AUTH.RESOURCE);
    assert.equal(p.get('client_secret'), null, 'öffentlicher Client: kein client_secret');
    assert.equal(t.access_token, 'AT');
  });
  it('weist dynamic_agent_client als Tausch-ID ab', async () => {
    await assert.rejects(() => AUTH.exchangeCode({
      discovery: { tokenEndpoint: 'x', resource: AUTH.RESOURCE },
      code: 'c', verifier: 'v', redirectUri: 'r', issuedClientId: AUTH.DYNAMIC_CLIENT,
      fetchImpl: mockFetch({}),
    }), /dynamic_agent_client darf nicht/);
  });
  it('meldet invalid_grant mit verwertbarem Code', async () => {
    const fetchImpl = mockFetch(baseMock({
      [`${ISSUER}/api/accounts/oauth/token`]: { status: 400, body: { error: 'invalid_grant', error_description: 'code expired' } },
    }));
    await assert.rejects(async () => AUTH.exchangeCode({
      discovery: await AUTH.discover(ISSUER, fetchImpl), code: 'c', verifier: 'v',
      redirectUri: 'r', issuedClientId: 'oaiapp_x', fetchImpl,
    }), (e) => e.code === 'invalid_grant');
  });
});

describe('chatgpt/buildRecord', () => {
  it('Plan-Freigabe folgt den gewährten Scopes', () => {
    const r = AUTH.buildRecord({
      token: { access_token: 'a', refresh_token: 'r', id_token: 'i', expires_in: 60, scope: 'openid chatgpt.tokens.use.direct' },
      claims: { sub: 'u', email: 'e@x.de' }, clientId: 'oaiapp_x', hostId: 'urn:uuid:h',
    });
    assert.equal(r.plan_authorized, true);
    assert.equal(r.scopes_from_response, true);
    assert.equal(r.email, 'e@x.de');
    assert.ok(r.expires_at > Date.now());
  });
  it('gültiges ID-Token allein erlaubt KEINE Plan-Nutzung', () => {
    const r = AUTH.buildRecord({
      token: { access_token: 'a', id_token: 'i', scope: 'openid profile email' },
      claims: { sub: 'u' }, clientId: 'oaiapp_x', hostId: 'h',
    });
    assert.equal(r.plan_authorized, false, 'nur Identität, keine Inferenz');
  });
  it('ohne scope-Antwort wird der angeforderte Satz als Fallback genutzt und markiert', () => {
    const r = AUTH.buildRecord({
      token: { access_token: 'a', id_token: 'i' }, claims: { sub: 'u' },
      clientId: 'oaiapp_x', hostId: 'h', requestedScopes: AUTH.SCOPE_ALL,
    });
    assert.equal(r.scopes_from_response, false);
    assert.equal(r.plan_authorized, true);
  });
});

describe('chatgpt/karten-aus-antwort', () => {
  it('liest JSON mit und ohne Markdown-Fence', () => {
    const a = CARDS.parseCards('```json\n{"cards":[{"front":"A","back":"B"}]}\n```');
    assert.deepEqual(a.cards, [{ front: 'A', back: 'B' }]);
    const b = CARDS.parseCards('{"cards":[{"front":"A","back":"B"}]}');
    assert.equal(b.cards.length, 1);
  });
  it('überspringt Vorgesprochene', () => {
    const p = CARDS.parseCards('Hier sind die Karten: {"cards":[{"front":"A","back":"B"}]} – viel Erfolg!');
    assert.equal(p.cards.length, 1);
  });
  it('verwirft leere, doppelte und zu lange Seiten', () => {
    const p = CARDS.parseCards(JSON.stringify({
      cards: [
        { front: 'A', back: 'B' },
        { front: 'a', back: 'b' },
        { front: '', back: 'X' },
        { front: 'Y', back: '' },
        { front: '  ', back: 'Z' },
        { front: 'C', back: 'x'.repeat(5000) },
      ],
    }));
    assert.equal(p.cards.length, 2, 'Duplikat, Leeres und Überlanges raus');
    assert.ok(p.cards[1].back.length <= CARDS.MAX_SIDE_CHARS);
  });
  it('entfernt <script>-Blöcke', () => {
    const p = CARDS.parseCards(JSON.stringify({ cards: [{ front: '<script>alert(1)</script>Frage', back: 'Antwort' }] }));
    assert.ok(!p.cards[0].front.includes('script'));
  });
  it('deckelt die Anzahl', () => {
    const cards = Array.from({ length: 100 }, (_, i) => ({ front: 'F' + i, back: 'B' + i }));
    const p = CARDS.parseCards(JSON.stringify({ cards }), { maxCards: 5 });
    assert.equal(p.cards.length, 5);
  });
  it('meldet Müll, ohne zu werfen', () => {
    assert.equal(CARDS.parseCards('kein json').ok, false);
    assert.equal(CARDS.parseCards('').ok, false);
    assert.equal(CARDS.parseCards('{"cards":[]}').ok, false);
  });
  it('akzeptiert auch eine nackte Liste', () => {
    assert.equal(CARDS.parseCards('[{"front":"A","back":"B"}]').cards.length, 1);
  });
  it('collectText liest Delta-Strom und JSON-Antwort', () => {
    assert.equal(CARDS.collectText('data: {"delta":"A"}\ndata: {"delta":"B"}\ndata: [DONE]'), 'AB');
    assert.equal(CARDS.collectText(JSON.stringify({ output_text: 'Hallo' })), 'Hallo');
    assert.equal(CARDS.collectText(JSON.stringify({
      output: [{ content: [{ type: 'output_text', text: 'X' }] }],
    })), 'X');
  });
});

describe('chatgpt/bild-vorbereitung', () => {
  it('baut eine data:URL', () => {
    const u = CARDS.imageDataUrl(Buffer.from([1, 2, 3]), 'image/png');
    assert.match(u, /^data:image\/png;base64,/);
    assert.equal(Buffer.from(u.split(',')[1], 'base64').length, 3);
  });
  it('lehnt fremde Formate und leere Bilder ab', () => {
    assert.throws(() => CARDS.imageDataUrl(Buffer.from([1]), 'image/tiff'), /nicht unterstützt/);
    assert.throws(() => CARDS.imageDataUrl(Buffer.alloc(0), 'image/png'), /Leeres Bild/);
  });
  it('deckelt die Bildgröße', () => {
    assert.throws(() => CARDS.imageDataUrl(Buffer.alloc(CARDS.MAX_IMAGE_BYTES + 1), 'image/png'), /zu groß/);
  });
  it('data:URL mit komplexem MIME-Typ wird akzeptiert', () => {
    assert.match(CARDS.imageDataUrl(Buffer.from([1]), 'image/png; charset=binary'), /^data:image\/png;/);
  });
});

describe('chatgpt/absicherung', () => {
  it('Host-Header muss Loopback sein', () => {
    assert.equal(HOST.hostAllowed('127.0.0.1:1455'), true);
    assert.equal(HOST.hostAllowed('localhost:1455'), true);
    assert.equal(HOST.hostAllowed('[::1]:1455'), true);
    assert.equal(HOST.hostAllowed('evil.example'), false, 'DNS-Rebinding');
    assert.equal(HOST.hostAllowed(''), false);
    assert.equal(HOST.hostAllowed('127.0.0.1.evil.example'), false);
  });
  it('Origin-Allowlist lässt lokale Herkünfte zu', () => {
    assert.equal(HOST.originAllowed('null'), true, 'file://');
    assert.equal(HOST.originAllowed('http://127.0.0.1:5173'), true);
    assert.equal(HOST.originAllowed('https://app.example', ['https://app.example']), true);
    assert.equal(HOST.originAllowed('https://evil.example'), false);
    assert.equal(HOST.originAllowed('https://evil.example', ['https://app.example']), false);
  });
});

/* ===================================================================== */

describe('chatgpt/host (integration)', () => {
  let h, port, base;

  async function start(mock, extraOpts) {
    await closeHost();
    h = HOST.createHost(Object.assign({
      port: 0,
      issuer: ISSUER,
      apiBase: API,
      fetchImpl: mockFetch(mock),
      log: (m) => { if (process.env.CG_DEBUG) console.error('[host]', m); },
    }, extraOpts || {}));
    port = await h.listen();
    base = `http://127.0.0.1:${port}`;
  }

  // Jeder Test startet einen eigenen Server – ohne Close bliebe die Eventloop
  // belegt und der Testlauf würde nie enden.
  async function closeHost() {
    if (!h) return;
    const old = h;
    h = null;
    try { await old.close(); } catch { /* schon zu */ }
  }

  /* Roher http.request statt fetch: undici poolt Sockets ueber Testgrenzen
   * hinweg, und der zwischenzeitlich geschlossene Server reisst sie ab
   * ("other side closed"). Kein Pool = kein Zustand zwischen den Tests.
   * Antworttext wird genau einmal gelesen (Callback = HTML, API = JSON). */
  function api(pathname, opts) {
    const o = opts || {};
    const payload = o.body == null ? null : o.body;
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port, path: pathname,
        method: o.method || 'GET',
        // agent:false = keine Socket-Wiederverwendung. Ohne das poolt der
        // globale Agent, und da jeder Test einen neuen (oft denselben)
        // ephemeren Port bekommt, landet der Client auf einem Sockel, den
        // der Vorgängertest schon geschlossen hat -> "socket hang up".
        agent: false,
        headers: {
          'content-type': 'application/json',
          ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}),
          ...(o.headers || {}),
        },
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body = null;
          try { body = text ? JSON.parse(text) : null; } catch { body = null; }
          resolve({ status: res.statusCode, body, text, headers: res.headers });
        });
      });
      req.on('error', (e) => reject(Object.assign(e, { testPath: pathname, testMethod: o.method || 'GET' })));
      if (payload) req.write(payload);
      req.end();
    });
  }

  // Der Token-Endpunkt-Mock muss ein zum nonce der Autorisierungs-URL
  // passendes id_token liefern, sonst scheitert die Prüfung korrekt.
  let lastNonce = '';
  function tokenMock(scope, extra) {
    return () => ({
      status: 200,
      body: Object.assign({
        access_token: 'AT', refresh_token: 'RT', expires_in: 3600, scope,
        id_token: signIdToken(goodClaims(lastNonce)),
      }, extra || {}),
    });
  }

  // Vollständige Anmeldung: signin -> authorizeUrl -> Callback -> Credentials.
  async function signIn(scope) {
    const s = await api('/federwerk/signin', { method: 'POST' });
    assert.equal(s.status, 200, 'signin fehlgeschlagen: ' + s.text);
    assert.ok(s.body && s.body.authorizeUrl, 'keine authorizeUrl: ' + s.text);
    const u = new URL(s.body.authorizeUrl);
    const state = u.searchParams.get('state');
    lastNonce = u.searchParams.get('nonce');
    const cb = await api(`/auth/callback?code=CODE&state=${encodeURIComponent(state)}&client_id=oaiapp_testclient`
      + `&scope=${encodeURIComponent(scope)}`, { method: 'GET' });
    return { signin: s, callback: cb, state };
  }

  beforeEach(() => { STORE.clearCredentials(); });
  // Server nach jedem Test schließen, sonst beendet sich der Lauf nicht.
  afterEach(async () => { await closeHost(); });
  after(() => { fs.rmSync(CFG, { recursive: true, force: true }); });

  it('Status ohne Anmeldung: nicht angemeldet, kein Token', async () => {
    await start(baseMock());
    const s = await api('/federwerk/status');
    assert.equal(s.status, 200);
    assert.equal(s.body.connected, false);
    assert.equal(s.body.sharing, false);
    assert.equal(s.body.ready, false);
    assert.ok(s.body.hostId.startsWith('urn:uuid:'));
  });

  it('Anmeldung legt Credentials an und erlaubt Plan-Nutzung', async () => {
    await start(baseMock({
      [`${ISSUER}/api/accounts/oauth/token`]: tokenMock('openid email chatgpt.tokens.use.direct'),
    }));
    const r = await signIn('openid email chatgpt.tokens.use.direct');
    assert.equal(r.callback.status, 200, r.callback.text);
    // Callback-Antwort ist HTML, kein JSON -> daher hier nicht prüfbar.
    const rec = STORE.loadCredentials();
    assert.ok(rec, 'Credentials müssen abgelegt sein');
    assert.equal(rec.client_id, 'oaiapp_testclient');
    assert.equal(rec.sub, 'user-abc-123');
    assert.ok(rec.scopes.includes('chatgpt.tokens.use.direct'));
    const st = await api('/federwerk/status');
    assert.equal(st.body.connected, true);
    assert.equal(st.body.sharing, true);
    assert.equal(st.body.ready, true);
    assert.ok(!JSON.stringify(st.body).includes('AT'), 'kein Token in der Statusauskunft');
  });

  it('nur Identität angemeldet: Inferenz bleibt gesperrt', async () => {
    await start(baseMock({
      [`${ISSUER}/api/accounts/oauth/token`]: tokenMock('openid profile email'),
    }));
    await signIn('openid profile email');
    const st = await api('/federwerk/status');
    assert.equal(st.body.connected, true);
    assert.equal(st.body.sharing, false);
    assert.equal(st.body.ready, false);
    const cards = await api('/federwerk/cards', {
      method: 'POST',
      body: JSON.stringify({ image: 'data:image/png;base64,iVBORw0KGgo=' }),
    });
    assert.equal(cards.status, 403);
  });

  it('Callback mit falschem state wird abgelehnt', async () => {
    await start(baseMock({
      [`${ISSUER}/api/accounts/oauth/token`]: tokenMock('openid'),
    }));
    await api('/federwerk/signin', { method: 'POST' });
    const cb = await api('/auth/callback?code=C&state=FALSCH');
    assert.equal(cb.status, 400);
    assert.equal(STORE.loadCredentials(), null);
  });

  it('Callback ohne offenen Versuch wird abgelehnt', async () => {
    await start(baseMock());
    const cb = await api('/auth/callback?code=C&state=S');
    assert.equal(cb.status, 400);
  });

  it('Callback mit access_denied erklärt den Fall', async () => {
    await start(baseMock());
    await api('/federwerk/signin', { method: 'POST' });
    const cb = await api('/auth/callback?error=access_denied&state=egal');
    assert.equal(cb.status, 400);
    assert.match(await cb.text, /ChatGPT-Plans wurde nicht freigegeben/);
  });

  it('Bild → Karten über die Responses API', async () => {
    let request = null;
    let sentHeaders = null;
    await start(baseMock({
      [`${ISSUER}/api/accounts/oauth/token`]: tokenMock('openid chatgpt.tokens.use.direct'),
      [`${API}/responses`]: (init) => {
        request = JSON.parse(init.body);
        sentHeaders = init.headers || {};
        return { status: 200, body: { output_text: JSON.stringify({ cards: [{ front: 'Fotosynthese', back: 'Licht → Chemie' }, { front: 'Mitochondrium', back: 'Kraftwerk' }] }) } };
      },
    }));
    await signIn('openid chatgpt.tokens.use.direct');
    const r = await api('/federwerk/cards', {
      method: 'POST',
      body: JSON.stringify({ image: 'data:image/png;base64,iVBORw0KGgo=', maxCards: 5, language: 'Deutsch' }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.cards.length, 2);
    assert.equal(r.body.cards[0].front, 'Fotosynthese');
    // Anfrage muss Bearer-Token und Bild als input_image enthalten.
    assert.equal(sentHeaders.authorization, 'Bearer AT', 'Zugriffstoken als Bearer mitschicken');
    assert.ok(Array.isArray(request.input));
    const content = request.input[0].content;
    assert.ok(content.some((c) => c.type === 'input_image' && String(c.image_url).startsWith('data:image/png;base64,')));
    assert.ok(content.some((c) => c.type === 'input_text' && /Deutsch/.test(c.text)));
    assert.equal(request.text.format.type, 'json_schema');
    assert.equal(request.text.format.strict, true);
  });

  it('API-Fehler der Responses API werden verständlich gemeldet', async () => {
    await start(baseMock({
      [`${ISSUER}/api/accounts/oauth/token`]: tokenMock('openid chatgpt.tokens.use.direct'),
      [`${API}/responses`]: { status: 429, body: { error: { message: 'rate limit reached' } } },
    }));
    await signIn('openid chatgpt.tokens.use.direct');
    const r = await api('/federwerk/cards', {
      method: 'POST', body: JSON.stringify({ image: 'data:image/png;base64,iVBORw0KGgo=' }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, false);
    assert.match(r.body.error, /429/);
    assert.match(r.body.hint, /Nutzungslimit/);
  });

  it('401 der Responses API nennt die erneute Anmeldung', async () => {
    await start(baseMock({
      [`${ISSUER}/api/accounts/oauth/token`]: tokenMock('openid chatgpt.tokens.use.direct'),
      [`${API}/responses`]: { status: 401, body: { error: { message: 'invalid token' } } },
    }));
    await signIn('openid chatgpt.tokens.use.direct');
    const r = await api('/federwerk/cards', {
      method: 'POST', body: JSON.stringify({ image: 'data:image/png;base64,iVBORw0KGgo=' }),
    });
    assert.match(r.body.hint, /neu anmelden/);
  });

  it('abgelaufenes Token wird über den Refresh-Token erneuert', async () => {
    let refreshed = false;
    await start(baseMock({
      [`${ISSUER}/api/accounts/oauth/token`]: (init) => {
        const body = new URLSearchParams(init.body);
        if (body.get('grant_type') === 'refresh_token') {
          refreshed = true;
          // Rotierter Refresh-Token: beide Felder müssen mitgeschrieben werden.
          return tokenMock('openid chatgpt.tokens.use.direct', { access_token: 'AT-NEU', refresh_token: 'RT-NEU' })({});
        }
        return tokenMock('openid chatgpt.tokens.use.direct')({});
      },
      [`${API}/responses`]: { status: 200, body: { output_text: '{"cards":[{"front":"A","back":"B"}]}' } },
    }));
    await signIn('openid chatgpt.tokens.use.direct');
    // Ablauf in die Vergangenheit setzen -> refresh muss greifen.
    const rec = STORE.loadCredentials();
    rec.expires_at = Date.now() - 1000;
    STORE.saveCredentials(rec);
    const r = await api('/federwerk/cards', {
      method: 'POST', body: JSON.stringify({ image: 'data:image/png;base64,iVBORw0KGgo=' }),
    });
    assert.equal(refreshed, true, 'Refresh-Token muss verwendet werden');
    assert.equal(r.body.cards.length, 1);
    const after = STORE.loadCredentials();
    assert.equal(after.access_token, 'AT-NEU');
    assert.equal(after.refresh_token, 'RT-NEU', 'rotierter Refresh-Token muss mitgeschrieben werden');
  });

  it('ungültiges Bildformat wird abgewiesen', async () => {
    await start(baseMock({
      [`${ISSUER}/api/accounts/oauth/token`]: tokenMock('openid chatgpt.tokens.use.direct'),
    }));
    await signIn('openid chatgpt.tokens.use.direct');
    const r = await api('/federwerk/cards', { method: 'POST', body: JSON.stringify({ image: 'nicht-eine-data-url' }) });
    assert.equal(r.status, 400);
  });

  it('Bild ohne Bild wird abgewiesen', async () => {
    await start(baseMock());
    const r = await api('/federwerk/cards', { method: 'POST', body: JSON.stringify({}) });
    assert.equal(r.status, 400);
  });

  it('DNS-Rebinding über fremden Host-Header wird abgewiesen', async () => {
    await start(baseMock());
    // fetch verbietet das Setzen von Host -> roher Request mit eigenem Header.
    const r = await api('/federwerk/status', { headers: { host: 'evil.example' } });
    assert.equal(r.status, 421, 'fremder Host-Header muss abgewiesen werden');
  });

  it('fremde Origin wird per Preflight abgewiesen', async () => {
    await start(baseMock());
    const r = await api('/federwerk/signin', {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    });
    assert.equal(r.status, 403);
  });

  it('lokale Origin bekommt CORS-Header', async () => {
    await start(baseMock());
    const r = await api('/federwerk/status', { headers: { origin: 'http://127.0.0.1:5173' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers['access-control-allow-origin'], 'http://127.0.0.1:5173');
  });

  it('allow-origin für eigene Herkunft', async () => {
    await start(baseMock(), { allowOrigin: ['https://notizen.example'] });
    const r = await api('/federwerk/status', { headers: { origin: 'https://notizen.example' } });
    assert.equal(r.status, 200);
  });

  it('zweite Anmeldung nutzt die bestehende client_id', async () => {
    await start(baseMock({
      [`${ISSUER}/api/accounts/oauth/token`]: tokenMock('openid chatgpt.tokens.use.direct'),
    }));
    await signIn('openid chatgpt.tokens.use.direct');
    const s2 = await api('/federwerk/signin', { method: 'POST' });
    assert.equal(s2.body.newRegistration, false);
    assert.match(s2.body.authorizeUrl, /client_id=oaiapp_testclient/);
  });

  it('Abmelden löscht die Credentials', async () => {
    await start(baseMock({
      [`${ISSUER}/api/accounts/oauth/token`]: tokenMock('openid chatgpt.tokens.use.direct'),
    }));
    await signIn('openid chatgpt.tokens.use.direct');
    assert.ok(STORE.loadCredentials());
    const r = await api('/federwerk/signout', { method: 'POST' });
    assert.equal(r.body.connected, false);
    assert.equal(STORE.loadCredentials(), null);
  });

  it('unbekannte Route 404', async () => {
    await start(baseMock());
    assert.equal((await api('/federwerk/gibtsnicht')).status, 404);
  });

  it('Health ist ohne Anmeldung erreichbar', async () => {
    await start(baseMock());
    const r = await api('/health');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
  });

  it('bindet ausschliesslich auf 127.0.0.1', async () => {
    await start(baseMock());
    const addr = h.server.address();
    assert.equal(addr.address, '127.0.0.1');
  });
});