/* Huelle um Blood (src/guest.blood, "guest-web"). Verhalten wie js/guest-web.js.
 * Einladung, Sitzung und Quelltext bleiben hier im Speicher der Seite: sie gehen weder in
 * den WASM-Speicher noch in Verlauf, Ablage oder Protokoll. */
(function () {
  'use strict';
  const byId = (id) => document.getElementById(id);
  const preview = byId('guestWebPreview');
  // Der Teil hinter # erreicht keinen Server; danach verschwindet er aus der Adresszeile.
  const match = /^#guest=([A-Za-z0-9_-]{43})$/.exec(location.hash);
  let invitation = match && match[1], granted = null, session = null, source = null, timer = null;
  history.replaceState(null, '', location.pathname);
  const ui = FederDom.attach(document, 'guest-web', { invited: !!invitation, title: byId('guestWebTitle').textContent, status: byId('guestWebStatus').textContent }, {
    'guest-forget'() { clearInterval(timer); timer = null; invitation = session = source = null; preview.replaceChildren(); },
    async 'guest-join'() {
      const result = await FederwerkApi.guestJoin(invitation);
      invitation = null; granted = result.token;
      return { kind: String(result.kind) };
    },
    async 'guest-content'() {
      session = granted; granted = null;
      const doc = await FederwerkApi.guestWebContent(session);
      source = doc.source;
      return { title: String(doc.title || ''), revision: String(doc.revision), loaded: source !== null };
    },
    'guest-watch'() { timer = setInterval(check, 4000); },
    'guest-status': async () => { await FederwerkApi.guestWebStatus(session); return {}; },
    'guest-preview'() { preview.replaceChildren(FWWebDocument.preview(document, source, 'Geteilte Webseite (isoliert)')); return {}; },
  });
  function check() { void ui.send('check'); }
  if (match) document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
})();
