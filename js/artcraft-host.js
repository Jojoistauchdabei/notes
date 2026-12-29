// The iframe owns the entire editor UI. Only file transport lives in Federwerk.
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
  const prefix = app + ':';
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
  const graphicsHint = 'WordCraft benötigt WebGL 2 oder WebGPU. Aktiviere die Grafikbeschleunigung oder verwende einen anderen Browser.';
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
    if (event.source !== frame.contentWindow || event.origin !== location.origin) return;
    const data = event.data;
    if (data?.type === prefix + 'failed') {
      if (app === 'wordcraft' && !ready && !dirty && !saving) {
        startupFailure(/webgl|wgpu|webgpu|surface/i.test(data.error) ? graphicsHint : 'Bitte prüfe die Verbindung und versuche es erneut.');
        return;
      }
      status.textContent = app === 'wordcraft' ? 'Dokument konnte nicht geladen werden.' : data.error || 'Editor konnte nicht starten.';
    } else if (data?.type === prefix + 'ready' && !ready) {
      ready = true;
      clearTimeout(timeout);
      frame.contentWindow.postMessage({type:prefix+'open',name,bytes}, location.origin);
      status.textContent = book.title;
      frame.focus();
    } else if (data?.type === prefix + 'dirty') {
      dirty = !!data.dirty;
      if (dirty) status.textContent = 'Ungespeichert';
    } else if (data?.type === prefix + 'save' && data.bytes instanceof ArrayBuffer) {
      // Keep exports in their native format as downloads. A Save As in the
      // editor's Office format becomes the Federwerk document itself.
      if (!data.name?.toLowerCase().endsWith('.'+ext)) {
        download(data.name || name, data.bytes);
        return;
      }
      let current = state.books.find(b => b.id === book.id);
      if (!current) return download(data.name, data.bytes);
      const raw = new Uint8Array(data.bytes);
      const parts = [];
      for (let i=0; i<raw.length; i+=32768) parts.push(String.fromCharCode(...raw.subarray(i,i+32768)));
      const artcraftBytes = btoa(parts.join(''));
      const title = data.saveAs ? data.name.replace(/[\\/]/g, '-').replace(new RegExp('\\.'+ext+'$','i'), '') : current.title;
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
  const name = book.title.replace(/[\\/]/g,'-') + '.' + ext;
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
  if (!/^(ani|photo|vector|pdf|film|light|design|effect|fig|texture|material|sound|cad|stencil)craft$/.test(app) && app !== 'craft-anything') return;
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
