/* Federwerk Office Engine -- Bindeglied zum WASM (DOCX/XLSX/PPTX).
 *
 * Das WASM stammt aus office-wasm/ und ist Apache-2.0 (WordCraft, GridCraft,
 * DeckCraft). Es wird nur geladen, wenn es wirklich gebraucht wird: 3 MiB
 * sollen nicht jeder beim Oeffnen des ersten Notizbuchs fliessen. Beim ersten
 * Bedarf wird office_wasm.js als Modul nachgeladen und die Datei im Browser
 * gecacht (Cache-Control immutable aus _headers).
 *
 * Vertrag des WASM (alle Fn arbeiten auf Uint8Array und JSON):
 *   await Engine.sniff(bytes)                  -> { kind }
 *   await Engine.docxToJson(bytes)             -> JSON-String
 *   await Engine.jsonToDocx(json)              -> Uint8Array
 *   await Engine.xlsxToJson(bytes)             -> JSON-String
 *   await Engine.jsonToXlsx(json)              -> Uint8Array
 *   await Engine.pptxToJson(bytes)             -> JSON-String
 *   await Engine.jsonToPptx(json)              -> Uint8Array
 *
 * Fehler werden nicht geworfen, sondern als { ok: false, error } gemeldet:
 * ein fehlendes WASM darf die App nie lahmlegen.
 */
(function () {
  'use strict';

  const WASM_JS = 'office_wasm.js';

  let ladePromise = null;
  let fehlerText = '';

  /* Das WASM liegt neben der Seite, nicht neben office-wasm/ -- scripts/build.js
   * kopiert es nach dist/. Basis aus dem Script-Tag nehmen, damit es auch
   * unter einem Unterpfad (/foo/) sitzt. */
  function basisAusDocument() {
    // build-dist bundles the Office adapter into js/app-<hash>.js and copies
    // office_wasm.js beside index.html. Resolve the app root from that bundle
    // URL so a deployment mounted at /some/path/ loads its sibling WASM files.
    const scripts = Array.from(document.scripts || []);
    const source = scripts.find(item => /\/js\/office-engine\.js(?:[?#].*)?$/.test(item.src));
    if (source) return new URL('../office-wasm/dist/', source.src).href;
    const s = scripts.find((item) => item.src && /\/js\/[^/]+\.js(?:[?#].*)?$/.test(item.src));
    if (s) return new URL('../', s.src).href;
    return new URL('.', document.baseURI).href;
  }

  /* Lädt das Modul genau einmal. Nach dem Aufruf ist `mod` das
   * wasm-bindgen-Init, das die .wasm nachlaedt. */
  function lade() {
    if (ladePromise) return ladePromise;
    ladePromise = (async () => {
      const url = basisAusDocument() + WASM_JS;
      const mod = await import(/* webpackIgnore: true */ url);
      // Ohne Objekt-URL laedt wasm-bindgen die .wasm relativ zum Skript; das
      // ist genau das gewuenschte Verhalten, darum hier bewusst nichts
      // weiterreichen.
      await mod.default({});
      return mod;
    })().catch((e) => {
      // Promise zuruecksetzen, damit ein spaeterer Versuch es erneut versucht.
      ladePromise = null;
      fehlerText = e && e.message ? e.message : String(e);
      return null;
    });
    return ladePromise;
  }

  const Engine = {
    /* Alle Aufrufe laufen ueber hier: einmal laden, dann ausfuehren. Fehler
     * werden zu { ok: false } -- die Aufrufer im Office-View zeigen das an,
     * statt eine Exception in die Oberflaeche zu schieben. */
    async call(fnName, arg) {
      const mod = await lade();
      if (!mod) return { ok: false, error: 'Office-Engine nicht verfügbar: ' + (fehlerText || 'unbekannt') };
      const fn = mod[fnName];
      if (typeof fn !== 'function') return { ok: false, error: 'Unbekannte Engine-Funktion: ' + fnName };
      try {
        return { ok: true, value: await fn(arg) };
      } catch (e) {
        return { ok: false, error: e && e.message ? e.message : String(e) };
      }
    },

    async sniff(bytes) {
      const r = await Engine.call('sniff', bytes);
      if (!r.ok) return r;
      try {
        return { ok: true, value: JSON.parse(r.value) };
      } catch (e) {
        return { ok: false, error: 'sniff lieferte kein JSON: ' + e.message };
      }
    },

    docxToJson(bytes) { return Engine.call('docxToJson', bytes); },
    jsonToDocx(json) { return Engine.call('jsonToDocx', String(json)); },
    xlsxToJson(bytes) { return Engine.call('xlsxToJson', bytes); },
    jsonToXlsx(json) { return Engine.call('jsonToXlsx', String(json)); },
    pptxToJson(bytes) { return Engine.call('pptxToJson', bytes); },
    jsonToPptx(json) { return Engine.call('jsonToPptx', String(json)); },
  };

  window.FederwerkOfficeEngine = Engine;
})();
