(function () {
  'use strict';
  const byId = id => document.getElementById(id);
  const join = byId('guestWebJoin'), run = byId('guestWebRun'), preview = byId('guestWebPreview');
  const status = byId('guestWebStatus');
  // Fragment avoids proxy/server logs, memory-only tokens avoid persistent
  // grants. No guest or owner data is placed in the sandbox parent API.
  const match = /^#guest=([A-Za-z0-9_-]{43})$/.exec(location.hash);
  let invitation = match && match[1], session = null, source = null, timer = null, inFlight = false;
  history.replaceState(null, '', location.pathname);
  function close(message) {
    clearInterval(timer); timer = null; invitation = session = source = null;
    preview.replaceChildren(); run.hidden = true; join.disabled = true; status.textContent = message;
  }
  async function check() {
    if (!session || inFlight) return;
    inFlight = true;
    try { await FederwerkApi.guestWebStatus(session); }
    catch { close('Gastfreigabe beendet, abgelaufen oder nicht erreichbar. Bitte den ursprünglichen Link erneut öffnen.'); }
    finally { inFlight = false; }
  }
  if (!invitation) { close('Kein gültiger Gastlink. Bitte den vollständigen Link öffnen.'); return; }
  join.addEventListener('click', async () => {
    join.disabled = true;
    try {
      const result = await FederwerkApi.guestJoin(invitation);
      invitation = null;
      if (result.kind !== 'web') throw new Error('Keine HTML-Freigabe.');
      session = result.token;
      const doc = await FederwerkApi.guestWebContent(session);
      source = doc.source;
      byId('guestWebTitle').textContent = doc.title || 'Geteiltes HTML-Dokument';
      status.textContent = 'Geteilte Revision ' + doc.revision + ' · nur Lesen · externe Ressourcen blockiert. Vorschau bewusst starten.';
      join.hidden = true; run.hidden = false;
      timer = setInterval(check, 4000);
    } catch { close('Gastfreigabe ungültig, abgelaufen oder nicht erreichbar.'); }
  });
  run.addEventListener('click', async () => {
    if (!session || source === null) return;
    try {
      await FederwerkApi.guestWebStatus(session);
      if (!session || source === null) return;
      preview.replaceChildren(FWWebDocument.preview(document, source, 'Geteilte Webseite (isoliert)'));
    } catch { close('Gastfreigabe beendet oder abgelaufen.'); }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
})();
