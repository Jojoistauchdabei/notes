// Federwerk Service Worker: App-Shell precachen, Rest per Stale-While-Revalidate.
// - dist/sw.js wird von scripts/build-dist.js umgeschrieben (Bundle-Hash statt
//   Einzeldateien) + per inject-version.js auf die Release-Version gestempelt.
// - Hinweis: js/updater.js ist im Release-Bundle js/app.bundle.*.js enthalten.
//   js/themes.js wird bewusst NICHT gebündelt (es laeuft synchron im <head>,
//   um data-theme vor dem ersten Paint zu setzen) und steht deshalb hier im
//   Precache: faellt es aus, gaebe es beim Offline-Start kein Theme-System
//   und damit auch kein Hell/Dunkel. Die Theme-Stylesheets unter css/themes/
//   sind nicht im Precache, sondern werden nach dem Start bei Bedarf
//   gecacht (Stale-While-Revalidate unten) – so bleibt die App-Shell schlank.
const CACHE = 'federwerk-v1.9.2-scope3-icons5';
const ASSETS = ['.', 'index.html', 'agent.html', 'datenschutz.html', 'support.html', 'css/info.css', 'present.html', 'md.html', 'css/styles.css', 'css/canvas.css', 'css/dashboard.css', 'css/home-chat.css', 'css/web-editor.css', 'css/ink-editor.css', 'css/dark.css', 'js/ink-editor.js', 'js/api.js', 'js/legacy-import.js', 'js/timetable.js', 'js/iserv.js', 'js/canvas.js', 'js/home-chat.js', 'js/sync-status.js', 'js/office-doc.js', 'js/web-document.js', 'js/web-editor.js', 'js/office-engine.js', 'js/office-bridge.js', 'js/office-writer.js', 'js/office-sheet.js', 'js/office-slides.js', 'js/craft-engine.js', 'js/craft-notebook-import.js', 'css/md-editor.css', 'js/account-scope.js', 'js/themes.js', 'js/sanitize.js', 'js/pencil.js', 'js/inkdraw.js', 'js/folders.js', 'js/split.js', 'js/markdown.js', 'js/editor.js', 'js/md-render.js', 'js/md-store.js', 'js/md-editor.js', 'js/vendor/markdown.js', 'js/vendor/markdown.wasm', 'js/gnzip.js', 'js/goodnotes.js', 'js/gnpdf-worker.js', 'js/optimize.js', 'js/store.js', 'js/pages-import.js', 'js/paper-templates.js', 'js/erase.js', 'js/laser.js', 'js/ink-index.js', 'js/graph.js', 'js/search.js', 'js/format-doc.js', 'js/pageflow.js', 'js/presentflow.js', 'js/flashcards.js', 'js/dialog.js', 'css/smart-ink.css', 'js/smart-ink-core.js', 'js/smart-ink.js', 'js/app.js', 'js/flash-ui.js', 'js/present.js', 'js/present-view.js', 'js/appwrite-files.js', 'js/appwrite-sync.js', 'js/liveshare.js', 'js/updater.js', 'js/ai-chat.js', 'js/ipad.js', 'manifest.webmanifest', 'altes_Papier.webp', 'altes_Papier.jpg', 'icons/logo.svg', 'icons/icon-192.png', 'icons/icon-512.png'];
ASSETS.push("js/vendor/nspell.bundle.js","js/dictionaries/de.aff","js/dictionaries/de.dic","js/dictionaries/en.aff","js/dictionaries/en.dic","js/dictionaries/chat-words.json");
// Pinned same-origin PDF renderer + font/CMap data, needed for first offline import.
const PDF_ASSETS = ["js/vendor/pdfjs-4.10.38/cmaps/78-EUC-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/78-EUC-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/78-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/78-RKSJ-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/78-RKSJ-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/78-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/78ms-RKSJ-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/78ms-RKSJ-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/83pv-RKSJ-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/90ms-RKSJ-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/90ms-RKSJ-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/90msp-RKSJ-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/90msp-RKSJ-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/90pv-RKSJ-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/90pv-RKSJ-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Add-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Add-RKSJ-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Add-RKSJ-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Add-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-CNS1-0.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-CNS1-1.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-CNS1-2.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-CNS1-3.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-CNS1-4.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-CNS1-5.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-CNS1-6.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-CNS1-UCS2.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-GB1-0.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-GB1-1.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-GB1-2.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-GB1-3.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-GB1-4.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-GB1-5.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-GB1-UCS2.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-Japan1-0.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-Japan1-1.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-Japan1-2.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-Japan1-3.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-Japan1-4.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-Japan1-5.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-Japan1-6.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-Japan1-UCS2.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-Korea1-0.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-Korea1-1.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-Korea1-2.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Adobe-Korea1-UCS2.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/B5-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/B5-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/B5pc-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/B5pc-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/CNS-EUC-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/CNS-EUC-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/CNS1-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/CNS1-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/CNS2-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/CNS2-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/ETHK-B5-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/ETHK-B5-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/ETen-B5-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/ETen-B5-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/ETenms-B5-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/ETenms-B5-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/EUC-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/EUC-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Ext-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Ext-RKSJ-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Ext-RKSJ-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Ext-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GB-EUC-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GB-EUC-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GB-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GB-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBK-EUC-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBK-EUC-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBK2K-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBK2K-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBKp-EUC-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBKp-EUC-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBT-EUC-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBT-EUC-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBT-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBT-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBTpc-EUC-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBTpc-EUC-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBpc-EUC-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/GBpc-EUC-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/HKdla-B5-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/HKdla-B5-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/HKdlb-B5-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/HKdlb-B5-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/HKgccs-B5-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/HKgccs-B5-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/HKm314-B5-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/HKm314-B5-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/HKm471-B5-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/HKm471-B5-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/HKscs-B5-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/HKscs-B5-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Hankaku.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Hiragana.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/KSC-EUC-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/KSC-EUC-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/KSC-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/KSC-Johab-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/KSC-Johab-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/KSC-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/KSCms-UHC-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/KSCms-UHC-HW-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/KSCms-UHC-HW-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/KSCms-UHC-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/KSCpc-EUC-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/KSCpc-EUC-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Katakana.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/NWP-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/NWP-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/RKSJ-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/RKSJ-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/Roman.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniCNS-UCS2-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniCNS-UCS2-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniCNS-UTF16-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniCNS-UTF16-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniCNS-UTF32-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniCNS-UTF32-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniCNS-UTF8-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniCNS-UTF8-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniGB-UCS2-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniGB-UCS2-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniGB-UTF16-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniGB-UTF16-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniGB-UTF32-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniGB-UTF32-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniGB-UTF8-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniGB-UTF8-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS-UCS2-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS-UCS2-HW-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS-UCS2-HW-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS-UCS2-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS-UTF16-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS-UTF16-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS-UTF32-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS-UTF32-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS-UTF8-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS-UTF8-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS2004-UTF16-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS2004-UTF16-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS2004-UTF32-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS2004-UTF32-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS2004-UTF8-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJIS2004-UTF8-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJISPro-UCS2-HW-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJISPro-UCS2-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJISPro-UTF8-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJISX0213-UTF32-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJISX0213-UTF32-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJISX02132004-UTF32-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniJISX02132004-UTF32-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniKS-UCS2-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniKS-UCS2-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniKS-UTF16-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniKS-UTF16-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniKS-UTF32-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniKS-UTF32-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniKS-UTF8-H.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/UniKS-UTF8-V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/V.bcmap", "js/vendor/pdfjs-4.10.38/cmaps/WP-Symbol.bcmap", "js/vendor/pdfjs-4.10.38/pdf.min.mjs", "js/vendor/pdfjs-4.10.38/pdf.worker.min.mjs", "js/vendor/pdfjs-4.10.38/standard_fonts/FoxitDingbats.pfb", "js/vendor/pdfjs-4.10.38/standard_fonts/FoxitFixed.pfb", "js/vendor/pdfjs-4.10.38/standard_fonts/FoxitFixedBold.pfb", "js/vendor/pdfjs-4.10.38/standard_fonts/FoxitFixedBoldItalic.pfb", "js/vendor/pdfjs-4.10.38/standard_fonts/FoxitFixedItalic.pfb", "js/vendor/pdfjs-4.10.38/standard_fonts/FoxitSerif.pfb", "js/vendor/pdfjs-4.10.38/standard_fonts/FoxitSerifBold.pfb", "js/vendor/pdfjs-4.10.38/standard_fonts/FoxitSerifBoldItalic.pfb", "js/vendor/pdfjs-4.10.38/standard_fonts/FoxitSerifItalic.pfb", "js/vendor/pdfjs-4.10.38/standard_fonts/FoxitSymbol.pfb", "js/vendor/pdfjs-4.10.38/standard_fonts/LiberationSans-Bold.ttf", "js/vendor/pdfjs-4.10.38/standard_fonts/LiberationSans-BoldItalic.ttf", "js/vendor/pdfjs-4.10.38/standard_fonts/LiberationSans-Italic.ttf", "js/vendor/pdfjs-4.10.38/standard_fonts/LiberationSans-Regular.ttf"];
self.addEventListener('install', e => {
  // Failed installs must leave the previous offline shell in control.
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.concat(PDF_ASSETS))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('federwerk-v') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  // /mcp (KI-Doku) und /mcp/ (API) werden nicht gecacht: Doku soll frisch
  // sein, die API ist ohnehin dynamisch (Bearer).
  if (url.pathname === '/mcp' || url.pathname.startsWith('/mcp/') || req.headers.has('authorization')) return;
  // Die eingebettete Code-IDE benoetigt eigene Navigationsdateien und
  // darf bei einem fehlenden Netztreffer nicht auf die Notizbuch-Shell fallen.
  if (url.pathname === '/code' || url.pathname.startsWith('/code/')) {
    // Only public IDE assets. Never cache handoff URLs or authentication.
    if (req.method === 'GET' && !url.search) {
      e.respondWith((async () => {
        const cache = await caches.open(CACHE);
        try {
          const response = await fetch(req);
          if (response.ok && response.type === 'basic') {
            await cache.put(req, response.clone()).catch(() => {});
          }
          return response;
        } catch (error) {
          const hit = await cache.match(req);
          if (hit) return hit;
          throw error;
        }
      })());
    }
    return;
  }
  // Navigationen: Netzwerk zuerst, offline auf die angefragte Seite und
  // erst dann auf die App-Shell zurueckfallen. Ohne den Zwischenschritt
  // landet /md.html (Markdown-Editor) offline im Notizbuch.
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => {
          // Die Shell (und damit auch index.html) bleibt zusaetzlich gepflegt.
          if (url.pathname === '/' || url.pathname === '/index.html') {
            c.put('index.html', copy.clone()).catch(() => {});
          }
          c.put(new Request(req.url), copy).catch(() => {});
        }).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(new Request(req.url), { cacheName: CACHE, ignoreSearch: true })
      .then((hit) => hit || caches.match('index.html', { cacheName: CACHE }))));
    return;
  }
  // Statische Assets: Cache zuerst, im Hintergrund aktualisieren.
  e.respondWith(caches.match(req, { cacheName: CACHE }).then((hit) => {
    const miss = fetch(req).then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => hit);
    return hit || miss;
  }));
});

