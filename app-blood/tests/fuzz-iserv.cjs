/* IServ-Ansichten und Regeln gegen das Original: gleiche Daten, gleiches HTML. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const repo = fs.realpathSync(fs.existsSync(path.join(__dirname, '../.repo')) ? path.join(__dirname, '../.repo') : path.join(__dirname, '../..'));
const B = require('../host/bridge.js'), N = require('../host/iserv.js');
const pure = (fn, args) => B.callText(541, JSON.stringify({ fn, ...args }));
const source = fs.readFileSync(path.join(repo, 'js/iserv.js'), 'utf8').replace('root.FederwerkIserv={', `root.T={render,collect,filePath,set(o){current=o.area;folderId=o.folder||null;folderName=o.folder_name;folderTrail=[];roomId=o.room||null;emailUid=o.uid||null;mailFolder=o.mailbox;emailOffset=o.offset;serverBase=o.server}};root.FederwerkIserv={`);
const ctx = { atob, btoa, TextDecoder, URL, console, document: { addEventListener() {} }, localStorage: { getItem: () => null } };
ctx.window = ctx; ctx.GrimoireSanitize = { sanitizeHtml: (h) => { ctx.last = h; return ''; } };
vm.runInNewContext(source, ctx);
const O = ctx.FederwerkIserv, T = ctx.T;

// Attribute sortieren; Zusaetze der Blood-Fassung (Fuellmarke, sofort gesetzte Bildadresse) weg.
const tidy = (h) => h.replace(/&amp;/g, '&').replace(/<(\w+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*>/g, (_, tag, attrs) => '<' + tag + ' ' + (attrs.match(/[\w-]+(?:="[^"]*")?/g) || []).filter((a) => a !== 'data-iserv-html=""' && !/^src="\/api\/iserv\/thumbnail/.test(a)).map((a) => a.replace(/=""$/, '').replace(/^style="(.*?);?"$/, 'style="$1"')).sort().join(' ') + '>');
let rnd = Number(process.env.SEED || 5), bad = 0, n = 0; const r = (k) => (rnd = (rnd * 48271) % 2147483647) % k, pick = (a) => a[r(a.length)], many = (f, k) => Array.from({ length: r(k) }, f);
const word = () => pick(['Heft', 'Übung <b>&"x\'', '😀 a', '', null, undefined, 0, 7, 'a.PDF', 'b.excalidraw', 'c.txt', 'Groß', 'x/y.pdf']);
const id = () => pick([Buffer.from('Files/Fach/Ä.pdf').toString('base64'), Buffer.from('Groups/x/a.PDF').toString('base64'), 'kaputt!', '', undefined, 'R3JvdXBz', 'abc']);
const entry = () => ({ id: id(), name: pick([word(), { text: word() }, { text: 'Ä.pdf' }]), type: pick([{ id: 'Folder' }, { id: 'File' }, undefined]), date: pick([{ display: '1.2.26' }, undefined]), size: pick([undefined, 5, '3 KB']), path: pick([undefined, '', '/Files/a/', { text: 'Files\\b\\' }, 'x/iserv/file/-/Groups/q', 'Files/a.PDF', '//z//']), thumbnail: pick([undefined, 'thumbnail/1', { link: '/iserv/file/thumbnail/2' }, { url: 'http://böse' }, '']), thumbnailUrl: pick([undefined, 'thumbnail/3']) });
const person = () => pick(['a@b.de', { personal: 'Ann <x>', mailbox: 'ann', host: 'b.de' }, { bare_address: 'c@d.de' }, { mailbox: 'nur' }, null, 5, {}, [{ personal: 'L', bare_address: 'l@m' }, 'z@z']]);
const mail = () => ({ id: pick([{ uid: r(99) }, undefined, 4]), uid: pick([undefined, 5, '6']), subject: word(), from: person(), date: pick(['2026-01-02', undefined]), seen: pick([true, false, undefined]), flags: pick([undefined, ['\\Seen'], { seen: true }, []]) });
const b64 = (s) => Buffer.from(s).toString('base64');
const part = () => pick(['<p>Direkt</p>', { contentType: 'html', content: b64('<p>Grüße 😀</p>') }, { contentType: 'text', content: b64('kürz') }, { content: 'a b\nc-_' }, b64('x').replace('=', ''), 'abc=d', '', null, { contentType: 'HTML', content: '/w==' }, { content: 'Ä' }]);
const attachment = () => pick([{ id: 1, filename: 'ä b.pdf', size: 1500 }, { data: { partId: '2.1', name: 'x', size: '10' } }, {}, { part: 3, data: { filename: 'q', size: 0 }, size: 2048 }]);
const event = () => ({ type: pick(['m.room.message', 'm.room.message', 'm.room.encrypted', 'm.room.member', 'm.room.name']), sender: pick(['@a:s', '@ich:s', undefined]), state_key: pick(['@a:s', '@ich:s']), event_id: pick(['e' + r(50), undefined]), origin_server_ts: r(1e9),
  content: pick([{ body: word(), name: word(), membership: 'join', displayname: word() }, { msgtype: 'm.image', body: word(), url: pick(['mxc://a/b ä', 'http://x', undefined]), file: pick([undefined, { url: 'mxc://c/d', key: { k: 'x"' }, v: 'v2' }, { url: 'x' }]), info: { mimetype: 'image/png' } }, undefined, {}]) });
const room = () => ({ state: { events: many(event, 4) }, timeline: { events: many(event, 5) }, unread_notifications: pick([undefined, { notification_count: 0 }, { notification_count: 2 }]) });
const boxes = () => pick([undefined, many(() => ({ absolutePath: pick([undefined, 'INBOX', 'A/B']), name: word(), unreadCount: pick([undefined, null, 3, '4']), unread_count: 7 }), 4), { INBOX: { name: 'Eingang', unread_count: 2 }, Alt: [{ path: 'p' }, null, 5] }]);
const ics = () => ['BEGIN:VCALENDAR', ...many(() => ['BEGIN:VEVENT', 'SUMMARY' + pick(['', ';X=Y']) + ':' + pick(['Fest\\, groß', 'a\\nb', '', 'x\r\n y']), 'DTSTART' + pick([';VALUE=DATE:20260105', ':20260106T101500', ':20260107T230000Z', ':quatsch', ':20260108T1015']), pick(['DTEND:20260106T000000', 'X:1', 'LOCATION:Aula']), 'END:VEVENT'].join(pick(['\r\n', '\n'])), 4), 'END:VCALENDAR'].join('\r\n');
const appointment = () => ({ title: pick([undefined, 'T <i>']), summary: word(), start: pick(['2026-01-05', '2026-01-05T10:00:00', '2026-01-31T23:30:00Z', 1767600000000, 'x']), end: pick([undefined, '2026-01-06']), allDay: pick([true, false, undefined]) });

function compare(what, input, a, b) { n++; if (a !== b && bad++ < 6) { let i = 0; while (a[i] === b[i]) i++; console.log(what, JSON.stringify(input).slice(0, 500), '\n  O ' + a.slice(Math.max(0, i - 60), i + 160), '\n  B ' + b.slice(Math.max(0, i - 60), i + 160)); } }
const attempt = (f) => { try { return f(); } catch (e) { return 'Fehler'; } };
function view(o, raw) {
  const opt = { folder: '', folder_name: 'Meine Dateien', room: '', uid: '', mailbox: 'INBOX', offset: 0, server: 'https://s.de', ...o };
  T.set(opt); ctx.last = '';
  const a = attempt(() => T.render({ content: raw })), filled = ctx.last;
  if (a === 'Fehler') return; // Das Original zeigt hier nur die Fehlermeldung.
  const [html, inner] = JSON.parse(pure('render', { ...opt, data: raw }));
  compare('Ansicht ' + o.area, raw, tidy(a), tidy(html)); compare('Markup ' + o.area, raw, filled, inner);
}
for (let i = 0; i < 2000; i++) {
  view({ area: pick(['folders', 'wolke']), ...pick([{}, { folder: 'R3JvdXBz', folder_name: 'Grüße <' }]) }, { data: pick([many(entry, 5), undefined]) });
  view({ area: 'email', mailbox: pick(['INBOX', 'A/B']), offset: pick([0, 30]) }, pick([{ messages: Array.from({ length: pick([0, 3, 30]) }, mail), total: pick([undefined, 5, '70', 'x']), mailboxes: boxes() }, { data: many(mail, 3), meta: { total: 9 } }, many(mail, 3), {}]));
  view({ area: 'email', uid: '7/ä', mailbox: 'A&B' }, { envelope: pick([undefined, { subject: word(), from: person(), date: 'heute' }]), subject: 'S', content: pick([undefined, { plain: pick([undefined, many(part, 3), 'nur']), rich: pick([undefined, many(part, 3), part()]) }]), attachments: pick([undefined, many(attachment, 4)]) });
  view({ area: 'messages' }, { currentUserId: '@ich:s', rooms: { join: Object.fromEntries(many(() => ['!r' + r(9), room()], 4)) } });
  view({ area: 'messages', room: '!r', server: pick(['', 'https://s.de']) }, { chunk: pick([undefined, many(event, 5)]), messages: many(event, 3), roomEncryption: pick(['encrypted', 'unencrypted', undefined]) });
  view({ area: 'sonst' }, pick([many(() => ({ subject: word(), title: word(), name: pick([word(), { text: 'N' }]), sender: word(), body: word(), lastMessage: { body: 'l' } }), 3), { events: many(mail, 3) }, { a: 1 }, '<p>Text ä</p>']));
  const e = event(); compare('Nachricht', e, tidy(O.matrixMessageHtml(e)), tidy(N.matrixMessageHtml(e)));
  const p = part(); compare('Mailteil', p, O.decodeMailRich(p), N.decodeMailRich(p));
  const text = ics(); compare('iCal', text, JSON.stringify(O.calendarEvents(text)), JSON.stringify(N.calendarEvents(text)));
  const cal = pick([text, many(appointment, 9), { events: many(appointment, 4) }, { a: { b: many(appointment, 3) } }, null]); compare('Kalender', cal, attempt(() => tidy(O.calendarGrid(cal))), attempt(() => tidy(N.calendarGrid(cal))));
  const x = entry(), name = String(x.name?.text || x.name || 'Datei'); compare('Pfad', x, T.filePath(x, name), pure('path', { data: x, name }));
  for (const [area, raw] of [['email', { messages: many(mail, 6) }], ['messages', { rooms: { join: { '!a:b': room(), '!c:d': room() } } }]]) {
    const rows = (a) => JSON.stringify(a.map(({ area, target, key, title, label, alert }) => ({ area, target: String(target), key, title, label, alert })));
    compare('Abgleich ' + area, raw, attempt(() => rows(T.collect(area, raw, { server: 'https://s.de', username: 'ich' }))), rows(JSON.parse(pure('collect', { area, data: raw, server: 'https://s.de', user: 'ich' }))));
  }
}
console.log(bad ? 'ABWEICHUNGEN ' + bad : 'identisch', n + ' Vergleiche');
process.exit(bad ? 1 : 0);
