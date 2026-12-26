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
    el('run').disabled = false;
  }
  const files = new Map();
  const handles = new Map();
  let directoryHandle = null;
  function addFile(name, source, autoRun = false, handle = null) {
    const language = /\.java$/i.test(name) ? 'java' : /\.py$/i.test(name) ? 'python' : null;
    if (!language) return false;
    let model = files.get(name);
    if (model) model.dispose();
    model = monaco.editor.createModel(source, language);
    files.set(name, model);
    if (handle) handles.set(name, handle);
    model.onDidChangeContent(() => { if (files.get(name) === model) el('storage').textContent = 'Änderungen bereit zum Speichern'; });
    const button = document.createElement('button'); button.textContent = name.split('/').pop(); button.title = name;
    button.onclick = () => select(name, model);
    const oldTab = [...el('tabs').querySelectorAll('button')].find(item => item.title === name);
    if (oldTab) oldTab.remove();
    el('tabs').append(button);
    renderTree();
    select(name, model);
    if (autoRun) el('run').click();
    return true;
  }
  function select(name, model) {
    editor.setModel(model);
    el('tabs').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', button.title === name ? 'true' : 'false'));
    el('storage').textContent = name;
    el('output').textContent = '';
    el('run').disabled = false;
    editor.focus();
  }
  for (const [language, example] of Object.entries(examples)) {
    let source = example;
    try { source = localStorage.getItem('federwerk.code.' + language) ?? example; } catch {}
    addFile(language === 'python' ? 'main.py' : 'Main.java', source);
  }
  el('openFiles').onclick = () => el('filePicker').click();
  el('openFolder').onclick = async () => {
    if ('showDirectoryPicker' in window) {
      try {
        directoryHandle = await showDirectoryPicker({ mode: 'readwrite' });
        handles.clear(); files.clear(); el('tabs').replaceChildren();
        await readDirectory(directoryHandle, '');
        renderTree();
        const first = [...files.keys()].find(name => /\.(py|java)$/i.test(name));
        if (first) { select(first, files.get(first)); el('run').click(); }
        el('status').textContent = directoryHandle.name + ' geöffnet';
      } catch (error) { if (error.name !== 'AbortError') el('status').textContent = error.message; }
    } else el('folderPicker').click();
  };
  async function readDirectory(directory, prefix) {
    for await (const [name, handle] of directory.entries()) {
      const path = prefix ? prefix + '/' + name : name;
      if (handle.kind === 'directory') await readDirectory(handle, path);
      else if (/\.(py|java)$/i.test(name)) { const file = await handle.getFile(); addFile(path, await file.text(), false, handle); }
    }
  }
  function renderTree() {
    const tree = el('tree'); tree.replaceChildren();
    for (const [name, model] of files) {
      const button = document.createElement('button'); button.textContent = name; button.onclick = () => select(name, model); tree.append(button);
    }
  }
  async function importFiles(input) {
    for (const file of input.files) {
      if (!/\.(py|java)$/i.test(file.name)) continue;
      addFile(file.webkitRelativePath || file.name, await file.text(), true);
    }
    input.value = '';
  }
  el('filePicker').onchange = event => importFiles(event.target);
  el('folderPicker').onchange = event => importFiles(event.target);
  const params = new URLSearchParams(location.search);
  const handoff = params.get('handoff');
  el('save').disabled = false;
  el('save').onclick = () => {
    const active = [...files.entries()].find(([, model]) => model === editor.getModel());
    const handle = active && handles.get(active[0]);
    if (handle) { handle.createWritable().then(async writable => { await writable.write(editor.getValue()); await writable.close(); el('status').textContent = 'Gespeichert: ' + active[0]; }).catch(error => el('status').textContent = error.message); return; }
    const link = document.createElement('a');
    link.download = active?.[0].split('/').pop() || 'main.txt';
    link.href = URL.createObjectURL(new Blob([editor.getValue()], { type: 'text/plain' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  el('stop').onclick = () => finish('Abgebrochen');
  el('run').onclick = () => {
    const output = el('output');
    output.textContent = '';
    el('status').textContent = 'WASM startet · Programm läuft …';
    el('run').disabled = true;
    el('stop').disabled = false;
    try {
      worker = new Worker('runner.js');
      worker.onerror = event => {
        output.textContent = event.message;
        finish('Fehler');
      };
      worker.onmessage = ({ data }) => {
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
      worker.postMessage({ source: editor.getValue(), language: editor.getModel().getLanguageId() });
    } catch (error) { finish(String(error)); }
  };
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => el('run').click());
  if (handoff) {
    try {
      const payload = JSON.parse(sessionStorage.getItem('federwerk-code-open-' + handoff) || 'null');
      sessionStorage.removeItem('federwerk-code-open-' + handoff);
      if (payload && ['python','java'].includes(payload.lang)) addFile(payload.name || (payload.lang === 'python' ? 'main.py' : 'Main.java'), payload.source, true);
    } catch (error) { el('status').textContent = 'Datei konnte nicht übernommen werden: ' + error.message; }
  }
}, error => { el('status').textContent = String(error); });
