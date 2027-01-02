/* Huelle um Blood (src/guest.blood, "shared-office"). Verhalten wie js/shared-office.js.
 * Hier bleiben Einladung und Sitzung (nur im Speicher der Seite, nie in WASM), die Texte in
 * ihren Feldern, Netz, Uhr und Dateien. Welche Fassung gilt, entscheidet Blood. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id), api = () => window.FederwerkApi;
  const draft = $('sharedText');
  let invitation = /^#guest=([A-Za-z0-9_-]{43})$/.exec(location.hash)?.[1] || null, token = null;
  const ownerId = /^#owner=(ow_[a-f0-9]{32})$/.exec(location.hash)?.[1] || null;
  if (invitation) history.replaceState(null, '', location.pathname);
  // revision: Grundlage des Entwurfs. next: letzte Antwort. latest: Fassung, die dem Entwurf entgegensteht.
  let revision, next = null, latest = null, baseText = '', timer = null;

  // Fehler mit Status: 401, 403 und 404 beenden die Seite, 409 ist ein Konflikt.
  const ask = (fn) => async (args) => { try { return await fn(args); } catch (e) { return { error: String(e.message), status: e.status }; } };
  const facts = (copy, more) => { next = copy; return { revision: copy.revision, mode: copy.mode, title: String(copy.title), ...more }; };
  const handlers = {
    'copy-say'(text) { $('sharedStatus').textContent = text; },
    'copy-title'(text) { $('sharedTitle').textContent = text; },
    'copy-join': ask(async () => { const r = await api().guestJoin(invitation); invitation = null; if (r.kind === 'office') token = r.token; return { kind: String(r.kind) }; }),
    'copy-get': ask(async () => facts(await (token ? api().guestOfficeGet(token) : api().sharedOfficeGet(ownerId)))),
    'copy-put': ask(async () => {
      const text = draft.value, input = { text, baseRevision: revision };
      const saved = await (token ? api().guestOfficeSave(token, input) : api().sharedOfficeSave(ownerId, input));
      return facts(saved, { same: draft.value === text });
    }),
    'copy-accept'(from) { const c = from === 'latest' ? latest : next; revision = c.revision; latest = null; baseText = draft.value = c.text; },
    'copy-rebase'() { revision = next.revision; baseText = next.text; },
    'copy-conflict'() { latest = next; $('sharedRemote').value = latest.text; },
    'copy-keep'() { $('sharedOld').value = draft.value; },
    'copy-forget'() { clearInterval(timer); invitation = token = next = latest = null; baseText = ''; draft.value = $('sharedRemote').value = $('sharedOld').value = ''; },
    'copy-watch'() { timer = setInterval(poll, 4000); },
    'copy-download'() {
      const u = URL.createObjectURL(new Blob([draft.value], { type: 'text/plain;charset=utf-8' })), a = document.createElement('a');
      a.href = u; a.download = 'WordCraft-Textkopie.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(u), 1000);
    },
    'copy-links': ask(async () => ({ rows: (await api().sharedOfficeLinks(ownerId)).map((r) => ({ id: String(r.shareId), mode: r.mode, when: new Date(r.expiresAt).toLocaleString('de-DE') })) })),
    'copy-invite': ask(async () => { const mode = $('sharedRole').value; const r = await api().sharedOfficeInvite(ownerId, { mode, expiresAt: Date.now() + Number($('sharedExpiry').value) * 3600000 }); globalThis.posthog?.capture('share_link_created', { share_type: 'office', mode }); return { origin: location.origin, token: String(r.invitationToken) }; }),
    'copy-revoke': ask(async (id) => { await api().shareRevoke(id); return {}; }),
    async 'copy-clipboard'() { try { await navigator.clipboard.writeText($('sharedLink').value); return { ok: true }; } catch { $('sharedLink').select(); return { ok: false }; } },
  };
  const ui = FederDom.attach(document, 'shared-office', { owner: !!ownerId, invited: !!invitation }, handlers);
  function poll() { void ui.send('poll'); }
  draft.addEventListener('input', () => { void ui.send('typed', { dirty: draft.value !== baseText }); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
})();
