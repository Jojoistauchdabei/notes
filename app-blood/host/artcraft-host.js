/* Huelle um Blood (src/crafthost.blood). Schnittstelle wie js/artcraft-host.js.
 * Der Rahmen besitzt die ganze Editor-Oberflaeche; hier liegen Rahmen, Dateiuebergabe und die
 * Pruefung von Absender und Herkunft. Was eine zugelassene Nachricht bewirkt, entscheidet Blood. */
const craftText = (op, input) => globalThis.FederBlood.callText(op, input);

window.openArtCraft = async function (book) {
  const [app, ext, encode, convert] = {
    doc: ['wordcraft','docx','jsonToDocx','toDocJson'],
    sheet: ['gridcraft','xlsx','jsonToXlsx','toSheetJson'],
    slides: ['deckcraft','pptx','jsonToPptx','toDeckJson']
  }[book.office.kind];
  const host = document.createElement('dialog');
  host.className = 'craft-host';
  host.innerHTML = '<header><button type="button">‹ Bibliothek</button><span role="status"></span></header><iframe allow="clipboard-read; clipboard-write; fullscreen"></iframe>';
  const frame = host.querySelector('iframe');
  frame.title = {wordcraft:'WordCraft',gridcraft:'GridCraft',deckcraft:'DeckCraft'}[app];
  const status = host.querySelector('span');
  let dirty = false, saving = 0, ready = false, asking = false;
  function startupFailure(message) {
    clearTimeout(timeout);
    status.textContent = 'WordCraft konnte nicht starten';
    frame.remove();
    const panel = document.createElement('section');
    panel.className = 'craft-recovery';
    const detail = document.createElement('p');
    detail.textContent = message + ' Dein Dokument bleibt erhalten.';
    const retry = document.createElement('button');
    retry.textContent = 'Erneut versuchen';
    retry.onclick = async () => {
      await close(new Event('close'));
      if (!host.isConnected) window.openArtCraft(book);
    };
    panel.append(detail, retry);
    host.append(panel);
    retry.focus();
  }
  async function graphicsAvailable() {
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (gl && !gl.isContextLost()) {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return true;
      }
    } catch { /* Try WebGPU separately. */ }
    try {
      return !!(navigator.gpu && document.createElement('canvas').getContext('webgpu')
        && await navigator.gpu.requestAdapter());
    } catch { return false; }
  }
  const graphicsHint = craftText(763, '');
  function guard(e) {
    if (dirty || saving) { e.preventDefault(); e.returnValue = ''; }
  }
  async function close(e) {
    e.preventDefault();
    if (saving || asking) return;
    if (dirty) {
      asking = true;
      const discard = await FederwerkDialog.confirm('Ungespeicherte Änderungen verwerfen?', { okLabel: 'Verwerfen', danger: true }).catch(() => false);
      asking = false;
      if (!discard || saving) return;
    }
    window.removeEventListener('message', receive);
    window.removeEventListener('beforeunload', guard);
    clearTimeout(timeout);
    host.close();
    host.remove();
    showLibrary();
  }
  function download(name, bytes) {
    const link = document.createElement('a');
    link.download = name;
    link.href = URL.createObjectURL(new Blob([bytes]));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
  async function receive(event) {
    // Sicherheitsgrenze: nur genau dieser Rahmen, nur genau unsere Herkunft. Erst danach
    // sieht Blood die Nachricht.
    if (event.source !== frame.contentWindow || event.origin !== location.origin) return;
    const data = event.data;
    if (typeof data?.type !== 'string' || (data.name != null && typeof data.name !== 'string')) return;
    const { act, text } = JSON.parse(craftText(760, JSON.stringify({
      app, ext, type: data.type.toWellFormed(), error: String(data.error || '').toWellFormed(), name: data.name == null ? null : data.name.toWellFormed(),
      dirty: !!data.dirty, binary: data.bytes instanceof ArrayBuffer, save_as: !!data.saveAs, ready, unsaved: dirty, saving: saving > 0,
    })));
    if (act === 'recover') startupFailure(text);
    else if (act === 'status') status.textContent = text;
    else if (act === 'open') {
      ready = true;
      clearTimeout(timeout);
      frame.contentWindow.postMessage({type:app+':open',name,bytes}, location.origin);
      status.textContent = book.title;
      frame.focus();
    } else if (act === 'dirty' || act === 'clean') {
      dirty = act === 'dirty';
      if (dirty) status.textContent = text;
    } else if (act === 'download') download(data.name || name, data.bytes);
    else if (act === 'save') {
      let current = state.books.find(b => b.id === book.id);
      if (!current) return download(data.name, data.bytes);
      const raw = new Uint8Array(data.bytes);
      const parts = [];
      for (let i=0; i<raw.length; i+=32768) parts.push(String.fromCharCode(...raw.subarray(i,i+32768)));
      const artcraftBytes = btoa(parts.join(''));
      const title = data.saveAs ? text : current.title;
      const conflict = JSON.stringify(current.office) !== loadedOffice;
      if (conflict) {
        // Weitere Speicherungen dieses Editors gehen in die Kopie.
        current = book = FederwerkOfficeDoc.keepConflictCopy(current, {title, office: {...JSON.parse(loadedOffice), artcraftBytes}});
      } else {
        current.office.artcraftBytes = artcraftBytes;
        current.title = title;
        current.updatedAt = Date.now();
      }
      loadedOffice = JSON.stringify(current.office);
      saving++;
      status.textContent = 'Speichert …';
      try {
        await GrimoireStore.saveNow(state);
        persistNow();
        status.textContent = conflict ? 'Neuere Fassung von einem anderen Gerät vorhanden · als Konflikt-Kopie gespeichert' : 'Lokal gespeichert';
      } catch {
        dirty = true;
        status.textContent = 'Speichern fehlgeschlagen · Kopie heruntergeladen';
        download(data.name,data.bytes);
      } finally { saving--; }
    }
  }
  const name = craftText(762, book.title) + '.' + ext;
  let bytes, loadedOffice;
  document.body.append(host);
  host.showModal();
  host.oncancel = host.querySelector('button').onclick = close;
  status.textContent = frame.title + ' lädt …';
  const timeout = setTimeout(() => { if (!ready) status.textContent = 'Editor lädt noch. Bitte Verbindung prüfen.'; },45000);
  try {
    if (app === 'wordcraft' && !(await graphicsAvailable())) {
      if (host.isConnected) startupFailure(graphicsHint);
      return;
    }
    if (!host.isConnected) return;
    loadedOffice = JSON.stringify(book.office);
    if (book.office.artcraftBytes) {
      bytes = Uint8Array.from(atob(book.office.artcraftBytes), c => c.charCodeAt(0));
    } else {
      const result = await FederwerkOfficeEngine[encode](FederwerkOfficeBridge[convert](book));
      if (!result.ok) throw new Error(result.error);
      bytes = new Uint8Array(result.value);
    }
    if (!host.isConnected) return;
    window.addEventListener('message',receive);
    window.addEventListener('beforeunload',guard);
    frame.src = 'artcraft/' + app + '/index.html?host=parent';
  } catch (error) {
    clearTimeout(timeout);
    if (app === 'wordcraft') {
      if (host.isConnected) startupFailure('Die Datei konnte nicht geöffnet werden.');
      return;
    }
    status.textContent = 'Öffnen fehlgeschlagen · ' + error.message;
  }
};

// Apps without Federwerk document bridges still run as their untouched
// first-party web apps inside the same full-screen shell.
window.openCraftStandalone = function (app, title) {
  if (craftText(761, String(app)) !== '1') return;
  const host = document.createElement('dialog');
  host.className = 'craft-host';
  host.innerHTML = '<header><button type="button">‹ Bibliothek</button><span></span></header><iframe allow="clipboard-read; clipboard-write; fullscreen; microphone; camera"></iframe>';
  const frame = host.querySelector('iframe');
  frame.title = title;
  host.querySelector('span').textContent = title;
  const close = event => {
    event.preventDefault();
    host.close();
    host.remove();
    showLibrary();
  };
  document.body.append(host);
  host.showModal();
  host.oncancel = host.querySelector('button').onclick = close;
  frame.src = 'artcraft/' + app + '/index.html';
};
