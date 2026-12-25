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
    for (const id of Object.keys(examples)) el(id).disabled = false;
    el('status').textContent = message;
    el('stop').disabled = true;
    el('run').disabled = false;
  }
  for (const [language, example] of Object.entries(examples)) {
    const key = 'federwerk.code.' + language;
    let source = example;
    try { source = localStorage.getItem(key) ?? example; } catch {}
    const model = monaco.editor.createModel(source, language);
    model.onDidChangeContent(() => {
      try {
        localStorage.setItem(key, model.getValue());
        el('storage').textContent = 'Lokal gespeichert';
      } catch { el('storage').textContent = 'Speichern fehlgeschlagen – Download nutzen'; }
    });
    el(language).onclick = () => {
      if (worker) return;
      editor.setModel(model);
      for (const id of Object.keys(examples)) el(id).setAttribute('aria-pressed', id === language);
      el('storage').textContent = '';
      el('output').textContent = 'Nur vertrauten Code ausführen. Python kann auf Browserdaten und Netzwerk zugreifen.';
      finish('Bereit');
      editor.focus();
    };
  }
  el('python').click();
  el('save').disabled = false;
  el('save').onclick = () => {
    const link = document.createElement('a');
    link.download = el(editor.getModel().getLanguageId()).textContent;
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
    for (const id of Object.keys(examples)) el(id).disabled = true;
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
}, error => { el('status').textContent = String(error); });
