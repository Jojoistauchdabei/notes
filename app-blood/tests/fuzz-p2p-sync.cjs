/* 1. reine Helfer, 2. der ganze Paarungsautomat: dieselben (auch boesartigen) Nachrichten,
 * Serverantworten und Zeitspruenge gegen Original und Blood, verglichen wird jeder Schritt. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const js = path.join(__dirname, '../.repo/js/');
globalThis.FederwerkSync = { loadRowMap: () => globalThis.META || {}, makeConflictTitle: (t) => t + ' (Konflikt)', recordConflictCopies() {} };
const A = require(js + 'p2p-sync.js'), B = require('../host/p2p-sync.js'), Folders = require(js + 'folders.js');
let rnd = +process.argv[2] || 5; const r = (n) => (rnd = (rnd * 48271) % 2147483647) % n, pick = (a) => a[r(a.length)];
let bad = 0, n = 0;
const show = (v) => JSON.stringify(v, (k, x) => (x === undefined ? '~undef' : typeof x === 'number' && !Number.isFinite(x) ? '~' + x : x));
const run = (f) => { try { return show(f()); } catch (e) { return 'WURF ' + e.message; } };
const same = (what, a, b, input) => { n++; if (a !== b && bad++ < 10) console.log(what, show(input)?.slice(0, 600), '\n  JS   ', String(a).slice(0, 700), '\n  Blood', String(b).slice(0, 700)); };

const b64 = (s) => Buffer.from(s).toString('base64');
const sdpBits = ['v=0', '\r\n', '\n', '\r', ' ', 'ä', '😀', 'a=fingerprint:sha-256 ' + Array(32).fill('aB').join(':'), 'A=FingerPrint:SHA-256 ' + Array(32).fill('09').join(':'), 'a=fingerprint:sha-1 00', Array(32).fill('AA').join(':'), 'a=fingerprint:', '\u2028', '"', '\\'];
const str = (bits, k) => { let s = ''; for (let i = r(k); i >= 0; i--) s += pick(bits); return s; };
const num = () => pick([undefined, null, 0, 1, 2, 3, '2', 'x', Infinity, -1, 2.5, true, 1e300]);
const id = () => pick(['a', 'b', 'c', 'd', 'ä', 1, '1', '', null, undefined, '__proto__', 'constructor', '😀']);
for (let i = 0; i < 12000; i++) {
  const desc = pick([null, 5, {}, { type: 'offer' }]) && r(3) === 0 ? pick([null, {}, { type: 'offer' }]) : { type: pick(['offer', 'answer', 'x', 5]), sdp: str(sdpBits, 5) };
  same('encode', run(() => A.encodeSignal(desc)), run(() => B.encodeSignal(desc)), desc);
  const body = pick([show(desc), '\ufeff' + show(desc), 'null', '[]', '5', '{"type":"offer","type":"answer","sdp":"x"}', '{"type":"offer","sdp":"\\u00e4"}', '{"type":"offer","sdp":5}', '{"type":"offer","sdp":" \\n"}', '{"type":"offer","sdp":"x"} ', '{"type":"offer","sdp":"x",}', '{', '']);
  let code = pick(['FWP2P1.', 'FWP2P1.', 'FWP2P1.', '', 'fwp2p1.']) + b64(body || '');
  for (let k = r(4); k > 0; k--) { const at = r(code.length + 1); code = pick([code.slice(0, at) + pick([' ', '\n', '=', '-', 'A', 'ä', '\u00a0', '/']) + code.slice(at), code.slice(0, at) + code.slice(at + 1), code, code + '=', code.trim() + ' ']); }
  same('decode', run(() => A.decodeSignal(code)), run(() => B.decodeSignal(code)), code);
  const mf = () => Array.from({ length: r(7) }, () => pick([null, 5, 0, 0, 0, 0, 0]) ?? null).map((x) => (x === 0 ? { id: id(), updatedAt: num() } : x));
  const m1 = pick([null, 'x', 0, 0, 0, 0]) === 0 ? mf() : null, m2 = mf();
  same('plan', run(() => A.planRequests(m1, m2)), run(() => B.planRequests(m1, m2)), [m1, m2]);
  const fo = Array.from({ length: r(8) }, () => ({ id: pick(['r1', 'r2', 'r3', 'r4', 'r5', '', 5]), name: pick(['Schule', ' Mathe ', '', null, 'ä', 'Ü😀', 7]), parentId: pick([null, 'r1', 'r2', 'r3', 'r4', 'weg', 5]), updatedAt: num() }));
  const mk = () => { let c = 0; return { createFolder(list, name, parentId) { const hit = list.find((f) => f.name === name && f.parentId === parentId); if (hit) return hit; const f = { id: 'n' + ++c, name, parentId }; list.push(f); return f; } }; };
  const l1 = [], l2 = [];
  same('ordner', run(() => [A.ensureRemoteFolders(l1, fo, mk()), l1]), run(() => [B.ensureRemoteFolders(l2, fo, mk()), l2]), fo);
  const book = (x) => ({ id: x, title: pick(['T', null, 5]), updatedAt: num(), p2pBase: num(), serverRev: num(), folderId: pick([null, 'f', 'g', undefined]), cloudRowId: pick(['c', undefined]), pages: pick([[], [], [], undefined]), _x: 1 });
  const st = { folders: [{ id: 'g' }], books: [book('a'), book('b')] }, inc = pick([null, 'x']) && r(8) === 0 ? null : book(pick(['a', 'a', 'a', 'z', '', 5]));
  globalThis.META = pick([{}, { a: { syncedLocalMs: num(), remoteUpdatedAtMs: num() } }]);
  const go = (M) => { const s = structuredClone(st); const res = M.mergeRemoteBook(s, structuredClone(inc), { f: 'g' }); s.books.forEach((b) => { if (/^k/.test(b.id)) b.id = 'kopie'; }); return [res.action, s]; };
  same('buch', run(() => go(A)), run(() => go(B)), [st, inc, META]);
}
console.log('Helfer:', n, 'Vergleiche,', bad, 'Abweichungen');

/* ---------- Automat ---------- */
const print = (b) => 'v=0\r\na=fingerprint:sha-256 ' + Array(32).fill(b).join(':') + '\r\n';
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise((f) => setImmediate(f)); };
function device(file, plan) {
  const trace = [], timers = new Map(); let clock = 0, tid = 0, asked = 0;
  const conn = { iceGatheringState: 'complete', addEventListener() {}, async setRemoteDescription(d) { this.remoteDescription = d; }, async createAnswer() { return { type: 'answer', sdp: plan.local }; }, async createOffer() { return { type: 'offer', sdp: plan.local }; }, async setLocalDescription(d) { this.localDescription = d; }, close() { trace.push('pc zu'); }, createDataChannel: () => ch };
  const ch = { label: 'federwerk', ordered: true, readyState: 'open', send(raw) { if (plan.sendFails && trace.length % 7 === 3) throw new Error('voll'); trace.push('-> ' + raw); }, close() { this.readyState = 'closed'; trace.push('kanal zu'); } };
  const fields = { p2pOfferIn: { value: A.encodeSignal({ type: 'offer', sdp: plan.remote }) }, p2pAnswerIn: { value: A.encodeSignal({ type: 'answer', sdp: plan.remote }) }, p2pStatus: { set textContent(t) { trace.push('# ' + t); } } };
  const ctx = vm.createContext({
    console, TextEncoder, TextDecoder, btoa, atob, performance: { now: () => clock }, FederBlood: require('../host/bridge.js'),
    setTimeout: (f, ms) => { if (ms === 7000) return 0; timers.set(++tid, [f, clock + ms, 0]); return tid; }, setInterval: (f, ms) => { timers.set(++tid, [f, clock + ms, ms]); return tid; },
    clearTimeout: (t) => timers.delete(t), clearInterval: (t) => timers.delete(t),
    RTCPeerConnection: function () { return conn; }, navigator: { get onLine() { return !(plan.offline && asked >= plan.offline); } }, location: { origin: 'https://t.invalid' },
    localStorage: { getItem: () => plan.owner }, document: { getElementById: (x) => fields[x] || null },
    GrimoireFolders: { ensureFolders() {}, createFolder: Folders.createFolder }, FederwerkApi: { cfg: () => ({ base: plan.base }) },
    FederwerkSync: { loadRowMap: () => ({}), makeConflictTitle: (t) => t + ' (Konflikt)', recordConflictCopies() {} },
    fetch: async (url, o) => {
      const b = JSON.parse(o.body), a = plan.answers[asked++ % plan.answers.length];
      trace.push('auth ' + [url, b.action, b.mine, b.peer, b.role, b.local, b.remote].join(' '));
      if (a === 'netz') throw new Error('netz');
      return { ok: a !== 403, json: async () => { if (a === 'kaputt') throw new Error('json'); return b.action === 'issue' ? { challenge: plan.challenge } : a === 'leer' ? null : a === 'nein' ? { ok: false, userId: 'u1' } : a === 'ohne' ? { ok: true } : { ok: true, userId: 'u1' }; } };
    },
    state: { folders: [], books: structuredClone(plan.books) },
  });
  ctx.window = ctx;
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx);
  return {
    trace, ch, ctx,
    async start() { if (plan.offer) { await ctx.FederwerkP2P.hostOffer(); await ctx.FederwerkP2P.finishHost(); } else { await ctx.FederwerkP2P.join(); conn.ondatachannel({ channel: ch }); } if (!plan.early) ch.onopen(); },
    async advance(ms) { await tick(); /* Zeit vergeht nie ohne Mikroaufgaben */ clock += ms; for (const [t, x] of [...timers]) if (timers.has(t) && x[1] <= clock) { if (x[2]) x[1] = clock + x[2]; else timers.delete(t); x[0](); await tick(); } },
  };
}
const C = 'c'.repeat(43), P = 'p_-'.repeat(15).slice(0, 43);
const whole = (o) => JSON.stringify(o);
function sends(books) {
  const out = [{ t: 'hello', v: 1, folders: [{ id: 'r', name: 'Ordner' }], manifest: books.map((b) => ({ id: b.id, updatedAt: b.updatedAt })) }];
  out.push({ t: 'req', ids: pick([['m1'], ['m1', 'm2', 'fremd', 5], [], 'x', undefined]) });
  for (const b of books) {
    const j = whole(b), cut = Math.ceil(j.length / 3) || 1, k = Math.max(1, Math.ceil(j.length / cut));
    out.push({ t: 'bookStart', id: b.id, chunks: k });
    for (let i = 0; i < k; i++) out.push({ t: 'chunk', id: b.id, i, data: j.slice(i * cut, (i + 1) * cut) });
    out.push({ t: 'bookEnd', id: b.id });
  }
  out.push({ t: 'replyDone' });
  return out;
}
const junk = () => pick([null, 5, 'x', [], {}, { t: 5 }, { t: 'hello', v: 1, folders: [], manifest: [] }, { t: 'hello', v: 1, folders: [], manifest: [], account: null }, { t: 'hello', v: '1', folders: [], manifest: [] }, { t: 'hello', v: 1, folders: {}, manifest: [] },
  { t: 'challenge', value: P }, { t: 'challenge', value: P + '\n' }, { t: 'challenge', value: 5 }, { t: 'ready' }, { t: 'ack' }, { t: 'req' }, { t: 'replyDone' }, { t: 'bookStart', id: 'x1', chunks: pick([0, 1, 1.5, 2000, 2001, '2', null, -1]) },
  { t: 'bookStart', id: pick(['x2', 'x3', '', null, 7]), chunks: 2 }, { t: 'chunk', id: 'x1', i: pick([0, 1, -1, 0.5, null, '0', 9]), data: pick(['{}', 5, 'x'.repeat(24000), 'x'.repeat(24001)]) }, { t: 'bookEnd', id: pick(['x1', 'x2', 'b1']) }, { t: 'unfug' }]);
(async () => {
  const before = n, seen = { fertig: 0, getrennt: 0 };
  for (let round = 0; round < 3000; round++) {
    const theirs = pick([[], [{ id: 'b1', title: 'Fern 😀', updatedAt: 5, pages: [] }], [{ id: 'b1', title: 'x', updatedAt: 5, pages: [] }, { id: 'm1', title: 'Neu', updatedAt: 50, pages: [] }], [{ id: 'b2', updatedAt: 1 }]]);
    const plan = {
      offer: r(2) === 1, early: r(40) === 0, local: r(15) ? print('AA') : pick([print('AA') + print('AB'), 'v=0', print('A')]), remote: r(15) ? print('bb') : pick(['v=0\r\na=fingerprint:sha-1 00', print('zz'), print('bb') + 'a=fingerprint:x']),
      base: pick(['', '', '', '', 'https://t.invalid', r(6) ? '' : 'https://boese.invalid']), owner: pick([null, null, '["https://t.invalid","u1"]', r(6) ? null : '["https://t.invalid","u2"]']),
      challenge: r(20) ? C : pick([undefined, 'kurz', C + '\n', 5]), offline: r(25) ? 0 : 1 + r(5), sendFails: r(12) === 0,
      answers: r(4) ? ['ok'] : ['ok', 'ok', ...Array.from({ length: 1 + r(12) }, () => 'ok'), pick(['netz', 403, 'leer', 'nein', 'ohne', 'kaputt'])],
      books: pick([[], [{ id: 'm1', title: 'Mein', updatedAt: 7, pages: [], _g: 1 }], [{ id: 'm1', title: 'Mein', updatedAt: 7, pages: ['ä'.repeat(60000)] }, { id: 'm2', updatedAt: 1, pages: [], _guestSession: true }]]),
    };
    const script = [{ t: 'challenge', value: P }, { t: 'ready' }, ...sends(theirs), { t: 'ack' }].map((m) => whole(m));
    if (r(2)) for (let k = 1 + r(3); k > 0; k--) { const at = r(script.length + 1); pick([() => script.splice(at, 0, whole(junk())), () => script.splice(at, 1), () => script.splice(at, 0, script[r(script.length)] || '{'), () => script.splice(at, 0, '{')])(); }
    const waits = script.map(() => (r(9) ? 0 : pick([100, 4000, 9999, 10000, 31000]))), burst = r(3) === 0;
    const out = [];
    for (const file of [js + 'p2p-sync.js', path.join(__dirname, '../host/p2p-sync.js')]) {
      const d = device(file, plan);
      try { await d.start(); } catch (e) { d.trace.push('start: ' + e.message); }
      if (!burst) await tick();
      for (let i = 0; i < script.length; i++) {
        if (waits[i]) await d.advance(waits[i]);
        if (d.ch.readyState === 'open' && d.ch.onmessage) d.ch.onmessage({ data: script[i] });
        if (!burst) await tick();
      }
      for (let i = 0; i < 4; i++) await tick();
      if (round % 3 === 0 && d.ch.onclose) d.ch.onclose();
      await d.advance(10000); await tick();
      d.trace.push(show(d.ctx.state.books.map((b) => [/^k/.test(b.id) ? 'kopie' : b.id, b.title, b.updatedAt])));
      out.push(d.trace.join('\n'));
    }
    if (/abgeschlossen: /.test(out[0])) seen.fertig++;
    if (/P2P beendet/.test(out[0])) seen.getrennt++;
    if (out[0] !== out[1]) {
      const a = out[0].split('\n'), b = out[1].split('\n'), at = a.findIndex((x, i) => x !== b[i]);
      same('Automat ab ' + at, a.slice(Math.max(0, at - 2), at + 4).map((x) => x.slice(0, 160)).join(' | '), b.slice(Math.max(0, at - 2), at + 4).map((x) => x.slice(0, 160)).join(' | '), script.map((x) => x.slice(0, 60)));
    } else n++;
  }
  console.log('Automat:', n - before, 'Sitzungen,', seen.fertig, 'abgeschlossen,', seen.getrennt, 'getrennt');
  console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch: ' + n + ' Vergleiche');
  process.exit(bad ? 1 : 0);
})();
