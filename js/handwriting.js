(() => {
  const panel = document.createElement('dialog');
  panel.id = 'handwriting';
  panel.setAttribute('aria-label','Handschrift prüfen');
  panel.innerHTML = `
    <header><strong>Handschrift prüfen</strong><button aria-label="Schließen" data-close>×</button></header>
    <p>Die Erkennung läuft auf diesem Gerät. Beim ersten Mal wird ein Sprachmodell geladen. Die Originalschrift bleibt erhalten.</p>
    <div><button data-read>Diese Seite erkennen</button><button data-all>Buch für Suche erfassen</button></div>
    <p role="status"></p>
    <label>Erkannter Text<textarea rows="5" spellcheck="false" placeholder="Hier kannst du Lesefehler berichtigen."></textarea></label>
    <div><select aria-label="Wörterbuch"><option value="de">Deutsch</option><option value="en">Englisch</option></select>
    <button data-check>Rechtschreibung prüfen</button></div>
    <section aria-live="polite"></section>
    <footer><button data-save>Für die Suche speichern</button></footer>`;
  document.body.append(panel);
  const el = selector => panel.querySelector(selector);
  const input = el('textarea'), status = el('[role=status]'), findings = el('section');
  let worker, workerSeq = 0, pending = new Map(), modelLoaded = false;
  let run = 0, book, page, source;

  function busy(value) {
    for (const control of panel.querySelectorAll('button:not([data-close]),textarea,select')) control.disabled = value;
  }
  function failPending(error) {
    for (const job of pending.values()) {
      clearTimeout(job.timer);
      job.reject(error);
    }
    pending.clear();
  }
  function cancelWorker() {
    const dead = worker;
    worker = null;
    modelLoaded = false;
    failPending(new Error('Erkennung abgebrochen.'));
    try { dead?.terminate(); } catch { /* ignore */ }
  }
  function stop() {
    run++;
    cancelWorker();
    busy(false);
  }
  panel.onclose = stop;
  el('[data-close]').onclick = () => panel.close();

  window.openHandwriting = () => {
    book = openBook();
    page = currentPage();
    if (!book || !page || liveReadonly() || book._guestSession) return alert('Nur in eigenen Notizbüchern verfügbar.');
    source = signature(page);
    input.value = window.inkTranscript(page);
    findings.replaceChildren();
    const lang = window.GrimoireInkIndex?.getBookLang?.(book) || book.lang;
    el('select').value = lang === 'en' ? 'en' : 'de';
    status.textContent = 'Seite ' + (book.pages.indexOf(page)+1) + ' von ' + book.pages.length
      + (input.value ? ' · Suchtext geladen' : '');
    panel.showModal();
  };

  // Keep the search record small and invalidate it when the ink changes.
  const H = window.FederwerkHandwritingCore;
  const signature = H.signature;
  window.inkTranscript = H.transcript;
  function save(p,key,text) {
    if (!p || !state.books.includes(book) || !book.pages.includes(p) || signature(p)!==key || liveReadonly())
      throw new Error('Das Dokument wurde geändert. Bitte erneut öffnen.');
    const clean = String(text || '').trim();
    if (clean) p.handwriting = {source:key,text:clean};
    else delete p.handwriting;
    book.updatedAt = Date.now();
    window.GrimoireSearch?.dropCorpusCache?.(book);
    persistSoon();
  }

  // TrOCR reads a single line. Group strokes by vertical overlap and
  // split very long lines at horizontal gaps before rasterizing.
  function lines(p) {
    const boxes = [];
    for (const stroke of p.strokes || []) {
      if (!stroke.points?.length || stroke.tool==='marker' || stroke.closed || stroke.fill) continue;
      let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity;
      for (const pt of stroke.points) {
        l=Math.min(l,pt.x); r=Math.max(r,pt.x); t=Math.min(t,pt.y); b=Math.max(b,pt.y);
      }
      if (Number.isFinite(l+r+t+b)) boxes.push({stroke,l,r,t,b,mid:(t+b)/2});
    }
    const rows=[];
    for (const box of boxes.sort((a,b)=>a.mid-b.mid)) {
      const row=rows.at(-1);
      if (!row || box.mid>row.b+Math.max(4,(row.b-row.t)*.22)) rows.push({t:box.t,b:box.b,items:[box]});
      else { row.items.push(box); row.t=Math.min(row.t,box.t); row.b=Math.max(row.b,box.b); }
    }
    const chunks=[];
    for (const row of rows) {
      let chunk;
      const h=Math.max(12,row.b-row.t);
      for (const box of row.items.sort((a,b)=>a.l-b.l)) {
        if (!chunk || (box.l-chunk.l>h*12 && box.l-chunk.r>h*.18) || box.l-chunk.l>h*20) {
          chunk={l:box.l,r:box.r,t:box.t,b:box.b,items:[],separator:chunk?' ':'\n'};
          chunks.push(chunk);
        }
        chunk.items.push(box.stroke);
        chunk.l=Math.min(chunk.l,box.l); chunk.r=Math.max(chunk.r,box.r);
        chunk.t=Math.min(chunk.t,box.t); chunk.b=Math.max(chunk.b,box.b);
      }
    }
    return chunks;
  }

  function ensureWorker() {
    if (worker) return worker;
    const next = new Worker('js/vendor/handwriting-worker.js', { type: 'module' });
    next.onmessage = ({ data }) => {
      if (!data || !data.id) return;
      const job = pending.get(data.id);
      if (!job) return;
      if (data.type === 'progress') { job.onProgress?.(data); return; }
      clearTimeout(job.timer);
      pending.delete(data.id);
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(typeof data.text === 'string' ? data.text : '');
    };
    const failed = () => {
      if (worker !== next) return;
      worker = null;
      modelLoaded = false;
      failPending(new Error('Erkennungsmodell nicht verfügbar. Verbindung prüfen.'));
      try { next.terminate(); } catch { /* ignore */ }
    };
    next.onerror = failed;
    next.onmessageerror = failed;
    worker = next;
    return next;
  }

  function recognize(line, onProgress) {
    const canvas = document.createElement('canvas');
    const pad = Math.max(6,(line.b-line.t)*.18);
    const w = Math.max(1,line.r-line.l+2*pad), h = Math.max(1,line.b-line.t+2*pad);
    const scale = Math.min(4,1600/w,320/h);
    canvas.width = Math.max(1,Math.ceil(w*scale));
    canvas.height = Math.max(1,Math.ceil(h*scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return Promise.reject(new Error('Canvas nicht verfügbar.'));
    ctx.fillStyle = 'white';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.scale(scale,scale);
    ctx.translate(pad-line.l,pad-line.t);
    for (const stroke of line.items) drawStroke(ctx,{...stroke,size:Math.max(2,stroke.size||2),color:'#111',alpha:1});
    const pixels = ctx.getImageData(0,0,canvas.width,canvas.height).data;
    let target;
    try { target = ensureWorker(); }
    catch { return Promise.reject(new Error('Erkennungsmodell nicht verfügbar. Verbindung prüfen.')); }
    return new Promise((resolve,reject) => {
      const id = ++workerSeq;
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error('Zeitüberschreitung beim Laden oder Erkennen. Bitte erneut versuchen.'));
        if (!pending.size) {
          const dead = worker;
          worker = null;
          modelLoaded = false;
          try { dead?.terminate(); } catch { /* ignore */ }
        }
      }, 120000);
      pending.set(id,{resolve,reject,onProgress,timer});
      try { target.postMessage({id,pixels,width:canvas.width,height:canvas.height},[pixels.buffer]); }
      catch (error) { clearTimeout(timer); pending.delete(id); reject(new Error('Erkennung konnte nicht gestartet werden.')); }
    });
  }

  async function read(all) {
    if (input.value.trim() !== window.inkTranscript(page)) {
      status.textContent='Bitte zuerst deine Änderungen speichern.';
      return;
    }
    if (!all && input.value && !confirm('Gespeicherten Suchtext durch neue Erkennung ersetzen?')) return;
    const token = ++run;
    busy(true);
    findings.replaceChildren();
    let done = 0, checkAfter = false;
    try {
      for (const p of (all ? book.pages : [page])) {
        if (token !== run) return;
        if (all && window.inkTranscript(p)) continue;
        const key = signature(p), chunks = lines(p);
        if (!chunks.length) continue;
        let text = '';
        for (const [i,line] of chunks.entries()) {
          if (token !== run) return;
          const position = 'Seite ' + (book.pages.indexOf(p)+1) + ' · Zeile ' + (i+1) + ' von ' + chunks.length;
          status.textContent = position + (modelLoaded ? '' : ' · Modell wird geladen …');
          const result = await recognize(line, (info) => {
            if (token !== run) return;
            if (info.status === 'progress' && info.total) {
              const pct = Math.max(0,Math.min(100,Math.round(info.loaded/info.total*100)));
              status.textContent = position + ' · Modell wird geladen (' + pct + ' %)';
            } else if (info.status === 'inference') {
              status.textContent = position + ' · erkenne …';
            }
          });
          if (token !== run) return;
          modelLoaded = true;
          if (result) text += line.separator + result;
        }
        if (!text.trim()) continue;
        save(p,key,text);
        if (p === page) { input.value = text.trim(); source = key; }
        done++;
      }
      if (token !== run) return;
      status.textContent = done ? done + (done === 1 ? ' Seite' : ' Seiten') + ' für die Suche gespeichert.' : 'Keine neue Handschrift erkannt.';
      if (input.value.trim()) checkAfter = true;
    } catch (e) {
      if (token === run) {
        modelLoaded = false;
        status.textContent = 'Erkennung unterbrochen. ' + e.message;
      }
    } finally {
      if (token === run) busy(false);
    }
    if (checkAfter && token === run) check();
  }

  function validWord(dict, word) {
    return dict.correct(word) || dict.correct(word[0]?.toLocaleUpperCase()+word.slice(1));
  }
  function compoundWord(dict, word) {
    if (word.length<8) return false;
    const possible = Array(word.length+1).fill(0);
    possible[0] = 1;
    for (let end=4; end<=word.length; end++) for (let start=0; start<=end-4; start++) {
      if (possible[start] && validWord(dict,word.slice(start,end)))
        possible[end] = Math.max(possible[end],possible[start]+1);
    }
    return possible[word.length]>=2;
  }
  function check() {
    findings.replaceChildren();
    if (!panel.open) return;
    const words=[...input.value.matchAll(/\p{L}[\p{L}’'-]*/gu)];
    if (!words.length) { findings.textContent='Zuerst Text erkennen oder eingeben.'; return; }
    const dict = window.FWAutoCorrect?.dictionary(el('select').value);
    if (!dict) {
      findings.textContent = 'Wörterbuch wird geladen …';
      window.FWAutoCorrect?.whenReady?.((ok) => {
        if (!panel.open) return;
        if (!ok) { findings.textContent = 'Wörterbuch nicht verfügbar.'; return; }
        if (input.value.trim()) check();
      });
      return;
    }
    const known = word => validWord(dict,word) || compoundWord(dict,word);
    const seen = new Set();
    for (const hit of words) {
      const word = hit[0], key = word.toLocaleLowerCase();
      if (word.length<2 || word.length>60 || seen.has(key) || known(word)) continue;
      seen.add(key);
      const row=document.createElement('div'), label=document.createElement('button');
      label.textContent=word; label.className='suspect';
      label.onclick=()=>{ input.focus(); input.setSelectionRange(hit.index,hit.index+word.length); };
      row.append(label);
      const suggestions = dict.suggest(word)
        .filter(s => s && s !== word && !/^-|-$/.test(s))
        .slice(0,3);
      for (const suggestion of suggestions) {
        const button=document.createElement('button');
        button.textContent=suggestion;
        button.title='Vorschlag übernehmen';
        button.onclick=()=>{
          input.focus();
          input.setRangeText(suggestion,hit.index,hit.index+word.length,'end');
          check();
          status.textContent='Änderungen noch speichern.';
        };
        row.append(button);
      }
      findings.append(row);
      if (seen.size===10) break;
    }
    if (!seen.size) findings.textContent='Keine auffälligen Wörter gefunden.';
  }
  input.oninput=()=>{ findings.replaceChildren(); status.textContent='Änderungen noch speichern.'; };
  el('select').onchange=check;
  el('[data-check]').onclick=check;
  el('[data-read]').onclick=()=>read(false);
  el('[data-all]').onclick=()=>read(true);
  el('[data-save]').onclick=()=>{
    try { save(page,source,input.value); status.textContent='Suchtext gespeichert.'; findings.replaceChildren(); }
    catch (e) { status.textContent=e.message; }
  };
})();
