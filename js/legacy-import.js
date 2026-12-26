// Legacy stores are never opened on boot. Only an explicit preview reads them.
(() => {
  'use strict';
  const scope = window.FederwerkScope;
  const el = id => document.getElementById('legacy' + id);
  const dialog = el('Dialog'), next = el('Next'), list = el('List'), status = el('Status');
  const ownerKey = 'federwerkSyncOwnerV1';
  const mismatch = 'Der alte Speicher ist für dieses Konto nicht freigegeben.';
  let operation, selection, busy;

  function check(job) {
    if (!scope?.active() || job.signal.aborted || operation !== job) throw new Error('Vorgang beendet.');
    const owner = localStorage.getItem(ownerKey);
    if (owner === null) {
      if (scope.id) throw new Error('Keine alte Kontozuordnung. Melde dich ab und übernimm die Dokumente ausschließlich lokal.');
    } else {
      // The old sync code persisted its serialized [server, userId] through lsSet.
      let binding;
      try { binding = JSON.parse(owner); } catch { throw new Error(mismatch); }
      if (!scope.id || binding !== JSON.stringify([scope.base || location.origin, scope.id])) throw new Error(mismatch);
    }
  }

  async function verify(job) {
    check(job);
    if (!scope.id) return;
    const user = await FederwerkApi.session();
    check(job);
    if (user?.id !== scope.id) throw new Error(mismatch);
    return user.email || user.id;
  }

  function sourceDb(name) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name);
      let absent = false;
      req.onupgradeneeded = () => { absent = true; req.transaction.abort(); };
      req.onerror = () => absent ? resolve(null) : reject(req.error);
      req.onsuccess = () => resolve(req.result);
    });
  }

  function read(db, store, key) {
    if (!db) return null;
    const os = db.transaction(store, 'readonly').objectStore(store);
    const req = key === undefined ? os.getAll() : os.get(key);
    return new Promise((resolve,reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function preview(job) {
    const email = await verify(job);
    const md = el('Kind').value === 'markdown';
    const db = await sourceDb(md ? 'fw-md' : 'grimoire-db');
    let items;
    try {
      check(job);
      if (md) {
        items = await read(db, 'docs') ?? JSON.parse(localStorage.getItem('fw-md-docs-v1') || '[]');
      } else {
        const raw = await read(db, 'kv', 'state') ?? localStorage.getItem('grimoire-dnd-v1');
        items = raw ? JSON.parse(raw).books : [];
      }
    } finally { db?.close(); }
    check(job);
    if (!Array.isArray(items)) throw new Error('Unbekanntes Speicherformat.');
    items = items.filter(x => x && !x._guestSession && (md ? typeof x.source === 'string' : Array.isArray(x.pages)));
    if (!items.length) { status.textContent = 'Keine passenden alten Dokumente gefunden.'; return; }
    el('Target').textContent = email
      ? 'Ziel · ' + email + (md ? ' · Lokaler Markdown-Editor' : ' · Bibliothek. Kopien können mit dem Server synchronisiert werden.')
      : 'Ziel · Anonym auf diesem Gerät. Die Kopien werden keinem Konto zugeordnet.';
    selection = {md, items};
    for (const [index, item] of items.entries()) {
      const label = document.createElement('label'), box = document.createElement('input');
      box.type = 'checkbox'; box.value = index;
      label.append(box, String(item.title || 'Ohne Titel') + (md ? '' : ' · ' + item.pages.length + ' S.'));
      list.append(label);
    }
    el('KindLabel').hidden = true;
    el('Consent').hidden = false;
    next.textContent = 'Auswahl kopieren';
    status.textContent = 'Bereits übernommene Versionen werden übersprungen.';
  }

  async function fingerprint(item) {
    const bytes = new TextEncoder().encode(JSON.stringify(item));
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(hash, n => n.toString(16).padStart(2, '0')).join('');
  }

  async function prepareBooks(items, job) {
    const db = await sourceDb('grimoire-db');
    const replacements = new Map(), blobs = new Map(), copies = [];
    try {
      for (const item of items) {
        check(job);
        const key = await fingerprint(item);
        const book = GrimoireStore._internals.stripRuntime(item);
        delete book.cloudRowId;
        book.id = uid(); book.folderId = null; book.updatedAt = Date.now();
        for (const page of book.pages) page.id = uid();
        for (const ref of GrimoireStore._internals.collectRefs(book)) {
          if (typeof ref === 'string' && /^data:image\//i.test(ref)) continue;
          if (!GrimoireStore._internals.isBlobRef(ref)) throw new Error('Externe oder fehlende Bildquelle. Auswahl bitte prüfen.');
          if (replacements.has(ref)) continue;
          const record = await read(db, 'blobs', ref.slice(5));
          if (!record?.bytes?.byteLength) throw new Error('Ein Bild fehlt. Die Auswahl wurde nicht übernommen.');
          const id = crypto.randomUUID();
          blobs.set(id, record);
          replacements.set(ref, 'blob:' + id);
        }
        const rewrite = ref => replacements.get(ref) || ref;
        for (const page of book.pages) {
          if (page.bg) page.bg = rewrite(page.bg);
          for (const image of page.images || []) image.src = rewrite(image.src);
        }
        for (const card of book.cards || []) {
          if (card.frontImg) card.frontImg = rewrite(card.frontImg);
          if (card.backImg) card.backImg = rewrite(card.backImg);
        }
        copies.push({key,book});
      }
    } finally { db?.close(); }
    return {copies,blobs};
  }

  async function migrate(job) {
    const {md,items} = selection;
    const chosen = Array.from(list.querySelectorAll('input:checked'), box => items[box.value]);
    await verify(job);
    let count;
    if (md) {
      const docs = await Promise.all(chosen.map(async item => ({
        id:'legacy-' + await fingerprint(item), title:String(item.title || 'Ohne Titel'),
        source:item.source, createdAt:Number(item.createdAt) || Date.now(), updatedAt:Date.now()
      })));
      check(job);
      await verify(job);
      count = await FederwerkMarkdownStore.importCopies(docs, () => check(job), job.signal);
    } else {
      const prepared = await prepareBooks(chosen, job);
      await flushLibraryBeforeSwitch();
      await verify(job);
      count = await GrimoireStore.importCopies(state, prepared, () => check(job), job.signal);
      if (count) { persistNow(); renderLibrary(); }
    }
    check(job);
    list.replaceChildren(); selection = null;
    el('Consent').hidden = next.hidden = true;
    el('Cancel').textContent = 'Schließen';
    status.textContent = count + ' übernommen · ' + (chosen.length-count) + ' bereits vorhanden. Die Originale sind unverändert.';
  }

  function update() {
    next.disabled = busy || !!selection && (!el('Check').checked || !list.querySelector('input:checked'));
  }
  dialog.onchange = event => {
    if (list.contains(event.target)) {
      el('Check').checked = false;
      status.textContent = list.querySelectorAll('input:checked').length + ' ausgewählt';
    }
    update();
  };
  el('Open').onclick = () => {
    operation = new AbortController();
    selection = null; busy = false;
    el('Target').textContent = scope?.id
      ? 'Die Vorschau öffnet nur Altbestände mit passender Kontozuordnung.'
      : 'Ohne Kontozuordnung ist der Altbestand nur lokal zugänglich. Öffne die Vorschau nur für deine eigenen Daten.';
    el('KindLabel').hidden = next.hidden = el('Check').checked = false;
    el('Consent').hidden = true;
    el('Cancel').textContent = 'Abbrechen';
    next.textContent = 'Vorschau laden';
    list.replaceChildren(); status.textContent = '';
    update(); dialog.showModal();
  };
  function cancel() { operation?.abort(); selection = null; list.replaceChildren(); dialog.close(); }
  el('Cancel').onclick = cancel;
  dialog.oncancel = cancel;
  scope?.signal.addEventListener('abort', cancel);
  window.addEventListener('storage', event => {
    if (dialog.open && (event.key === ownerKey || event.key === null)) cancel();
  });
  next.onclick = async () => {
    const job = operation;
    busy = true; update();
    status.textContent = 'Wird geprüft …';
    dialog.querySelectorAll('input,select').forEach(e => e.disabled = true);
    try { await (selection ? migrate(job) : preview(job)); }
    catch (e) {
      if (!job.signal.aborted) status.textContent = e instanceof DOMException ? 'Speicher nicht verfügbar oder voll. Originale bleiben erhalten.' : e.message;
    } finally {
      if (operation === job) {
        dialog.querySelectorAll('input,select').forEach(e => e.disabled = false);
        busy = false; update();
      }
    }
  };
})();
