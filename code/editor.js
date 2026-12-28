const el = id => document.getElementById(id);
const examples = {
  python: 'print("Hallo aus Python!")\n',
  java: `public class Main {
    public static void main(String[] args) {
        System.out.println("Hallo aus Java!");
    }
}
`
};

require.config({ paths: { vs: new URL('vs', location.href).href } });
require(['vs/editor/editor.main'], () => {
  const editor = monaco.editor.create(el('editor'), {
    model: null, theme: 'vs-dark', automaticLayout: true, fontSize: 15,
    minimap: { enabled: false }, padding: { top: 14 }, scrollBeyondLastLine: false
  });
  let worker;
  function finish(message) {
    worker?.terminate();
    worker = null;
    el('status').textContent = message;
    el('stop').disabled = true;
    const activeName = [...files.entries()].find(([, model]) => model === editor.getModel())?.[0] || '';
    el('run').disabled = !/\.(py|java)$/i.test(activeName);
  }
  const files = new Map();
  const entries = new Map();
  const handles = new Map();
  // Same tab, server and account only. Never persist file handles or execute on restore.
  const scope = window.FederwerkScope;
  const draftKey = scope?.prefix + 'code-drafts-v1';
  const dirty = new Set();
  const original = new Map();
  let selected = '', protectedLocally = false;
  function describe() {
    el('storage').textContent = selected + (dirty.has(selected) ? ' · Geändert' : '') +
      (dirty.size ? (protectedLocally ? ' · Entwürfe in diesem Tab: ' : ' · Ungesichert: ') + dirty.size : '');
    el('save').textContent = handles.has(selected) ? 'Speichern' : 'Download';
    el('discard').disabled = !dirty.has(selected);
    for (const tab of el('tabs').querySelectorAll('button')) {
      tab.textContent = (dirty.has(tab.title) ? '● ' : '') + tab.title.split('/').pop();
    }
  }
  function checkpoint() {
    protectedLocally = false;
    try {
      if (scope?.active()) {
        if (dirty.size) sessionStorage.setItem(draftKey, JSON.stringify({
          selected, files: Array.from(dirty, name => [name, files.get(name).getValue(), original.get(name)])
        }));
        else sessionStorage.removeItem(draftKey);
        protectedLocally = true;
      }
    } catch { /* Quota or disabled storage: keep the navigation guard active. */ }
    describe();
  }
  window.addEventListener?.('beforeunload', event => {
    // Session storage survives reloads but disappears when the tab closes.
    if (dirty.size && (!scope || scope.active())) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  el('discard').onclick = () => {
    if (dirty.has(selected) && confirm('Änderungen in ' + selected + ' verwerfen?')) {
      files.get(selected).setValue(original.get(selected));
    }
  };
  function addFile(name, source, handle = null, activate = true) {
    const ext = name.split('.').pop().toLowerCase();
    const language = ({py:'python',java:'java',js:'javascript',jsx:'javascript',ts:'typescript',tsx:'typescript',html:'html',htm:'html',css:'css',json:'json',md:'markdown',txt:'plaintext',xml:'xml',yml:'yaml',yaml:'yaml',sh:'shell',sql:'sql',rs:'rust',c:'c',h:'c',cpp:'cpp',hpp:'cpp',go:'go',rb:'ruby',php:'php',toml:'ini',ini:'ini',properties:'ini',kt:'kotlin',swift:'swift'})[ext];
    if (!language) return false;
    let model = files.get(name);
    if (dirty.has(name)) {
      let i = 1;
      while (files.has(i + '-' + name)) i++;
      return addFile(i + '-' + name, source, handle, activate);
    }
    if (model) model.dispose();
    handles.delete(name);
    original.set(name, source);
    model = monaco.editor.createModel(source, language);
    files.set(name, model);
    entries.set(name, { kind: 'file', openable: true });
    if (handle) handles.set(name, handle);
    model.onDidChangeContent(() => {
      if (files.get(name) !== model) return;
      if (model.getValue() === original.get(name)) dirty.delete(name);
      else dirty.add(name);
      checkpoint();
    });
    const button = document.createElement('button'); button.textContent = name.split('/').pop(); button.title = name;
    button.onclick = () => select(name, model);
    const oldTab = [...el('tabs').querySelectorAll('button')].find(item => item.title === name);
    if (oldTab) oldTab.remove();
    el('tabs').append(button);
    renderTree();
    if (activate) select(name, model);
    return name;
  }
  function select(name, model) {
    editor.setModel(model);
    el('tabs').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', button.title === name ? 'true' : 'false'));
    selected = name;
    el('save').disabled = !model;
    describe();
    if (!worker) el('output').textContent = '';
    el('run').disabled = Boolean(worker) || !/\.(py|java)$/i.test(name);
    if (model) editor.focus();
  }
  for (const [language, example] of Object.entries(examples)) {
    addFile(language === 'python' ? 'main.py' : 'Main.java', example, null, false);
  }
  let initial = 'Main.java';
  try {
    const saved = scope?.active() && JSON.parse(sessionStorage.getItem(draftKey));
    if (Array.isArray(saved?.files)) {
      for (const row of saved.files) {
        if (!Array.isArray(row) || row.length !== 3 || !row.every(x => typeof x === 'string')) continue;
        const [name, text, base] = row;
        if (!addFile(name, text, null, false)) continue;
        original.set(name, base);
        dirty.add(name);
      }
      if (dirty.size) initial = dirty.has(saved.selected) ? saved.selected : dirty.values().next().value;
      protectedLocally = true;
    }
  } catch { /* No readable draft. */ }
  select(initial, files.get(initial));
  el('status').textContent = 'Editor bereit';
  el('openFiles').onclick = () => el('filePicker').click();
  let folderVersion = 0;
  el('openFolder').onclick = async () => {
    if ('showDirectoryPicker' in window) {
      let version = folderVersion;
      try {
        const directoryHandle = await showDirectoryPicker({ mode: 'readwrite' });
        if (version !== folderVersion) return;
        if (dirty.size && !confirm('Alle geänderten Dateien verwerfen und Ordner öffnen?')) return;
        version = ++folderVersion;
        dirty.clear(); original.clear(); checkpoint();
        if (worker) finish('Abgebrochen');
        select('', null);
        for (const model of files.values()) model.dispose();
        handles.clear(); files.clear(); entries.clear(); el('tabs').replaceChildren();
        renderTree();
        await readDirectory(directoryHandle, '', version);
        if (version !== folderVersion) return;
        renderTree();
        const first = [...files.keys()].find(name => /\.(py|java)$/i.test(name)) || files.keys().next().value;
        if (first) select(first, files.get(first));
        el('status').textContent = directoryHandle.name + (first ? ' geöffnet' : ' · Keine unterstützten Dateien');
      } catch (error) { if (version === folderVersion && error.name !== 'AbortError') el('status').textContent = error.message; }
    } else el('folderPicker').click();
  };
  async function readDirectory(directory, prefix, version) {
    for await (const [name, handle] of directory.entries()) {
      if (version !== folderVersion) return;
      const path = prefix ? prefix + '/' + name : name;
      if (handle.kind === 'directory') { entries.set(path + '/', { kind: 'directory', openable: false }); await readDirectory(handle, path, version); }
      else {
        entries.set(path, { kind: 'file', openable: false });
        const file = await handle.getFile();
        if (version !== folderVersion) return;
        const ext = name.split('.').pop().toLowerCase();
        if (file.size <= 2 * 1024 * 1024 && ({py:1,java:1,js:1,jsx:1,ts:1,tsx:1,html:1,htm:1,css:1,json:1,md:1,txt:1,xml:1,yml:1,yaml:1,sh:1,sql:1,rs:1,c:1,h:1,cpp:1,hpp:1,go:1,rb:1,php:1,toml:1,ini:1,properties:1,kt:1,swift:1})[ext]) {
          const source = await file.text();
          if (version !== folderVersion) return;
          addFile(path, source, handle, false);
        }
      }
    }
  }
  function renderTree() {
    const tree = el('tree'); tree.replaceChildren();
    for (const name of [...entries.keys()].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}))) {
      const entry = entries.get(name), depth = name.split('/').length - 1;
      const button = document.createElement('button'); button.textContent = (entry.kind === 'directory' ? '📁 ' : entry.openable ? '📄 ' : '▪ ') + name.split('/').filter(Boolean).pop();
      button.style.paddingLeft = (8 + depth * 14) + 'px'; button.title = name;
      if (entry.openable) button.onclick = () => select(name, files.get(name)); else button.disabled = true;
      tree.append(button);
    }
  }
  async function importFiles(input) {
    const version = folderVersion;
    let active = null;
    for (const file of input.files) {
      if (file.size > 2 * 1024 * 1024) continue;
      const name = file.webkitRelativePath || file.name;
      const source = await file.text();
      if (version !== folderVersion) { input.value = ''; return; }
      const opened = addFile(name, source, null, false);
      if (opened) active = opened;
      else entries.set(name, { kind: 'file', openable: false });
    }
    renderTree();
    if (active) select(active, files.get(active));
    input.value = '';
  }
  el('filePicker').onchange = event => importFiles(event.target);
  el('folderPicker').onchange = event => importFiles(event.target);
  const params = new URLSearchParams(location.search);
  const handoff = params.get('handoff');
  el('save').onclick = () => {
    const active = [...files.entries()].find(([, model]) => model === editor.getModel());
    const handle = active && handles.get(active[0]);
    if (!active) return;
    if (handle) {
      const [name, model] = active;
      const snapshot = model.getValue();
      handle.createWritable().then(async writable => {
        await writable.write(snapshot);
        await writable.close();
        if (files.get(name) !== model) return;
        original.set(name, snapshot);
        if (model.getValue() === snapshot) dirty.delete(name);
        else dirty.add(name);
        checkpoint();
        el('status').textContent = 'Gespeichert: ' + name;
      }).catch(error => el('status').textContent = error.message);
      return;
    }
    const link = document.createElement('a');
    link.download = active?.[0].split('/').pop() || 'main.txt';
    link.href = URL.createObjectURL(new Blob([editor.getValue()], { type: 'text/plain' }));
    link.click();
    el('status').textContent = 'Download angefordert';
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  el('stop').onclick = () => finish('Abgebrochen');
  el('run').onclick = () => {
    if (worker || el('run').disabled) return;
    const output = el('output');
    output.textContent = '';
    el('status').textContent = 'WASM startet · Programm läuft …';
    el('run').disabled = true;
    el('stop').disabled = false;
    try {
      const currentWorker = new Worker('runner.js');
      worker = currentWorker;
      currentWorker.onerror = event => {
        if (worker !== currentWorker) return;
        output.textContent = event.message;
        finish('Fehler');
      };
      currentWorker.onmessage = ({ data }) => {
        if (worker !== currentWorker) return;
        if (data.error) {
          output.append(data.error);
          finish('Fehler');
        } else if (data.done) finish('Fertig');
        else {
          output.append(data.text + '\n');
          output.scrollTop = output.scrollHeight;
          if (output.childNodes.length > 5000) finish('Ausgabelimit erreicht');
        }
      };
      currentWorker.postMessage({ source: editor.getValue(), language: editor.getModel().getLanguageId() });
    } catch (error) { finish(String(error)); }
  };
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => el('run').click());
  if (handoff) {
    try {
      const payload = JSON.parse(sessionStorage.getItem('federwerk-code-open-' + handoff) || 'null');
      sessionStorage.removeItem('federwerk-code-open-' + handoff);
      if (payload && ['python','java'].includes(payload.lang)) addFile(payload.name || (payload.lang === 'python' ? 'main.py' : 'Main.java'), payload.source);
    } catch (error) { el('status').textContent = 'Datei konnte nicht übernommen werden: ' + error.message; }
  }
}, error => { el('status').textContent = String(error); });
