/* Local bilingual typing assistant for Federwerk text inputs. */
(() => {
  'use strict';
  const KEY = 'fw-autocorrect-v1';
  const DICTIONARY_CHUNK = 2000;
  const COMMON = {
    de: { 'tastertur': 'Tastatur', 'tastertureingaben': 'Tastatureingaben', 'verbesserrungen': 'Verbesserungen' },
    en: { 'teh': 'the', 'adn': 'and', 'recieve': 'receive', 'becuase': 'because', 'dont': "don't", 'im': "I'm", 'wont': "won't", 'thier': 'their' }
  };
  const targets = '#editorContent, #editorSource, #aiChatInput, [data-chat-input], [data-fw-autocorrect], textarea:not([readonly]):not([disabled]), input[type="text"]:not([readonly]):not([disabled]), [contenteditable="true"]';
  let state;
  try { state = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { state = {}; }
  state.learned ||= {}; state.rejected ||= {}; state.words ||= {};
  if (typeof state.enabled !== 'boolean') state.enabled = true;
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} };
  const fold = s => String(s).toLocaleLowerCase();
  const isTarget = el => el && el.matches && el.matches(targets);
  const tokenAtCaret = el => {
    if (el.isContentEditable) {
      const sel = getSelection(); if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
      const n = sel.anchorNode; if (!n || n.nodeType !== 3 || !el.contains(n)) return null;
      const before = n.textContent.slice(0, sel.anchorOffset), m = before.match(/[\p{L}'’-]+$/u);
      return m ? { word: m[0], start: sel.anchorOffset - m[0].length, end: sel.anchorOffset, node: n, rich: true } : null;
    }
    const p = el.selectionStart; if (p == null || p !== el.selectionEnd) return null;
    const before = el.value.slice(0, p), m = before.match(/[\p{L}'’-]+$/u);
    return m ? { word: m[0], start: p - m[0].length, end: p, rich: false } : null;
  };
  const records = () => Object.entries(state.learned).map(([bad, row]) => ({ bad, good: row.good, count: row.count || 0, rejected: state.rejected[bad] || 0 })).sort((a,b) => b.count-a.count);
  let spell = { de: null, en: null }, roots = { de: [], en: [] }, chatWords = new Map();
  let dictionariesReady = false;
  const typoDistance = (a,b) => {
    let prev2=null,prev=Array.from({length:b.length+1},(_,i)=>i);
    for(let i=1;i<=a.length;i++) { const row=[i]; for(let j=1;j<=b.length;j++) { let v=Math.min(row[j-1]+1,prev[j]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));if(prev2&&i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1])v=Math.min(v,prev2[j-2]+1);row[j]=v; }prev2=prev;prev=row; }
    return prev[b.length];
  };
  const validWord = (model, word) => model.correct(word) || model.correct(word[0]?.toLocaleUpperCase()+word.slice(1));
  const compoundWord = (model, word) => {
    if(word.length<8)return false;
    const possible=Array(word.length+1).fill(0);possible[0]=1;
    for(let end=4;end<=word.length;end++) for(let start=0;start<=end-4;start++) {
      if(possible[start] && validWord(model,word.slice(start,end))) { possible[end]=Math.max(possible[end],possible[start]+1); }
    }
    return possible[word.length]>=2;
  };
  const modelKnows = (model, word) => validWord(model,word) || compoundWord(model,word);
  const dictionarySuggestions = (word, models) => {
    const key=fold(word), candidates=new Map(), limit=key.length<5?1:2;
    for(const model of models) if(model) for(const suggestion of model.suggest(word).slice(0,8)) {
      const d=typoDistance(key,fold(suggestion));if(d>0&&d<=limit)candidates.set(fold(suggestion),{word:suggestion,distance:d,chatCount:chatWords.get(fold(suggestion))||0});
    }
    for(const lang of (models.includes(spell.de)?['de']:[]).concat(models.includes(spell.en)?['en']:[])) for(const root of roots[lang]) {
      if(Math.abs(root.length-key.length)>limit)continue;
      const d=typoDistance(key,fold(root));if(d>0&&d<=limit) {
        const prior=candidates.get(fold(root));if(!prior||d<prior.distance)candidates.set(fold(root),{word:root,distance:d,chatCount:chatWords.get(fold(root))||0});
      }
    }
    return [...candidates.values()].sort((a,b)=>a.distance-b.distance||((b.chatCount||0)-(a.chatCount||0))).slice(0,3).map(row=>{
      if(/^\p{Lu}/u.test(word))return row.word[0].toLocaleUpperCase()+row.word.slice(1);
      return row.word;
    });
  };
  const modelsForLanguage = language => language === 'de' ? [spell.de] : language === 'en' ? [spell.en] : [spell.de, spell.en];
  const isKnownWord = (word, models) => models.some(model => model && modelKnows(model, word));
  let dictionaryLoad = null;
  const dictionaryWaiters = [];
  function settleDictionaries(ok) {
    for (const fn of dictionaryWaiters.splice(0)) {
      try { fn(ok); } catch { /* ignore */ }
    }
  }
  function whenReady(fn) {
    if (typeof fn !== 'function') return;
    if (dictionariesReady) { try { fn(true); } catch { /* ignore */ } return; }
    dictionaryWaiters.push(fn);
    loadDictionaries();
  }
  // Lets input and painting run in between. Unlike setTimeout, messages are not throttled in background tabs.
  const pause = () => new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(null);
  });
  // Same result as new FWNSpell(aff, dic), but in short steps.
  async function buildDictionary(aff, dic) {
    const model = new FWNSpell(aff), words = [], lines = dic.split('\n');
    // dictionary() compiles the compound rules after every call, so it may only see them with the last chunk.
    const compoundRules = model.compoundRules;
    model.compoundRules = [];
    for (let i = 1; i < lines.length; i += DICTIONARY_CHUNK) {
      await pause();
      const chunk = lines.slice(i, i + DICTIONARY_CHUNK);
      if (i + DICTIONARY_CHUNK >= lines.length) model.compoundRules = compoundRules;
      // dictionary() skips the first line (the entry count), hence the leading line break. The trailing one makes it skip comments at the end of a chunk, too.
      model.dictionary('\n' + chunk.join('\n') + '\n');
      for (const line of chunk) {
        const word = line.split(/[\s/]/,1)[0];
        if (/^\p{L}[\p{L}'’-]*$/u.test(word)) words.push(word);
      }
    }
    return { model, words };
  }
  const loadDictionaries = () => dictionaryLoad ||= (async () => {
    try {
      const read = async file => { const response = await fetch('js/dictionaries/' + file); if(!response.ok) throw new Error('Dictionaries unavailable'); return response.text(); };
      const [deAff,deDic,enAff,enDic,chat] = await Promise.all(['de.aff','de.dic','en.aff','en.dic','chat-words.json'].map(read));
      const de = await buildDictionary(deAff,deDic), en = await buildDictionary(enAff,enDic);
      for (const row of JSON.parse(chat)) if(row&&typeof row.word==='string')chatWords.set(fold(row.word),row.count||1);
      for (const word of Object.keys(state.words)) { de.model.personal(word); en.model.personal(word); }
      spell = { de: de.model, en: en.model }; roots = { de: de.words, en: en.words };
      dictionariesReady = true;
      syncSettings();
      if(active) render(active.el,tokenAtCaret(active.el)||active.token);
      settleDictionaries(true);
    } catch (error) { dictionaryLoad = null; syncSettings(); settleDictionaries(false); console.warn('Federwerk-Wörterbücher konnten nicht geladen werden.',error); }
  })();
  if (state.enabled) loadDictionaries();
  let bar;
  function ensureBar() {
    if (bar) return bar;
    bar = document.createElement('section'); bar.id = 'fw-autocorrect-bar'; bar.setAttribute('aria-label','Autokorrektur');
    bar.innerHTML = '<div class="fw-ac-head"><strong>Autokorrektur</strong><select aria-label="Sprache"><option value="auto">Deutsch + Englisch</option><option value="de">Deutsch</option><option value="en">Englisch</option></select><button type="button" class="fw-ac-close" aria-label="Leiste schließen">×</button></div><div class="fw-ac-suggestions"></div><div class="fw-ac-history"></div>';
    document.body.appendChild(bar);
    bar.querySelector('.fw-ac-close').onclick = () => { bar.classList.remove('visible'); };
    bar.querySelector('select').onchange = e => setLanguage(e.target.value);
    bar.querySelector('select').value = state.language || 'auto';
    return bar;
  }
  let active = null;
  let lastApplied = null;
  function positionBar(el) {
    if (!bar || !el || !bar.classList.contains('visible')) return;
    bar.style.display = '';
    const viewport = window.visualViewport;
    const leftEdge = viewport ? viewport.offsetLeft : 0;
    const topEdge = viewport ? viewport.offsetTop : 0;
    const width = viewport ? viewport.width : window.innerWidth;
    const height = viewport ? viewport.height : window.innerHeight;
    const barWidth = Math.max(0, Math.min(520, width - 16));
    bar.style.width = `${barWidth}px`;
    bar.style.maxHeight = `${Math.max(0, height - 16)}px`;
    const chatForm = el.closest && el.closest('[data-chat-form]');
    const input = (chatForm || el).getBoundingClientRect();
    const panel = bar.getBoundingClientRect();
    const margin = 8;
    const x = Math.max(leftEdge + margin, Math.min(
      input.left + input.width / 2 - panel.width / 2,
      leftEdge + width - panel.width - margin
    ));
    const roomAbove = input.top - topEdge - 2 * margin;
    const roomBelow = topEdge + height - input.bottom - 2 * margin;
    const useAbove = roomAbove >= panel.height || roomAbove >= roomBelow;
    const room = useAbove ? roomAbove : roomBelow;
    if (room < 48) {
      bar.style.display = 'none';
      return;
    }
    bar.style.maxHeight = Math.min(height - 16, room) + 'px';
    const y = useAbove ? input.top - bar.getBoundingClientRect().height - margin : input.bottom + margin;

    bar.style.left = `${x}px`;
    bar.style.top = `${y}px`;
  }
  function repositionBar() {
    if (active && bar && bar.classList.contains('visible')) window.requestAnimationFrame(() => { if (active) positionBar(active.el); });
  }
  window.addEventListener('resize', repositionBar);
  window.addEventListener('scroll', repositionBar, true);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', repositionBar);
    window.visualViewport.addEventListener('scroll', repositionBar);
  }
  function syncSettings() {
    const enabled=document.getElementById('settingsAutocorrectEnabled'), language=document.getElementById('settingsAutocorrectLanguage'), status=document.getElementById('settingsAutocorrectStatus');
    if(enabled)enabled.checked=state.enabled;
    if(language)language.value=state.language||'auto';
    if(status)status.textContent=dictionariesReady ? `Deutsch + English geladen · ${chatWords.size.toLocaleString('de-DE')} Chatwörter` : dictionaryLoad ? 'Deutsche und englische Wörterbücher werden geladen …' : 'Wörterbücher konnten nicht geladen werden.';
  }
  function setEnabled(value) { state.enabled=!!value;save();if(!state.enabled&&bar)bar.classList.remove('visible');if(state.enabled)loadDictionaries();syncSettings(); }
  function setLanguage(value) { state.language=['auto','de','en'].includes(value)?value:'auto';save();if(bar)bar.querySelector('select').value=state.language;if(active&&state.enabled)render(active.el,tokenAtCaret(active.el)||active.token);syncSettings(); }
  window.FWAutoCorrect={setEnabled,setLanguage,syncSettings:()=>{loadDictionaries();syncSettings();},dictionary:lang=>spell[lang],whenReady};
  function render(el, token) {
    active = { el, token };
    const b = ensureBar(), suggestions = b.querySelector('.fw-ac-suggestions'), history = b.querySelector('.fw-ac-history');
    const key = fold(token.word), lang = b.querySelector('select').value;
    const dicts = lang === 'de' ? [COMMON.de] : lang === 'en' ? [COMMON.en] : [COMMON.de, COMMON.en];
    const activeSpell = modelsForLanguage(lang);
    const wordIsKnown = isKnownWord(token.word, activeSpell);
    let candidates = [];
    if (!wordIsKnown) {
      for (const d of dicts) if (d[key]) candidates.push(d[key]);
      const learned=state.learned[key]?.good;
      if (learned && !candidates.includes(learned) && (!activeSpell.some(Boolean)||activeSpell.some(model=>model&&modelKnows(model,learned)))) candidates.unshift(learned);
      if (!candidates.length && activeSpell.every(Boolean)) {
        candidates = dictionarySuggestions(token.word,activeSpell).filter(word=>fold(word)!==key);
      }
    }
    const knownWords = state.words;
    const dist = (a,c) => { let r=Array.from({length:c.length+1},(_,i)=>i); for(let i=1;i<=a.length;i++){const q=[i];for(let j=1;j<=c.length;j++)q[j]=Math.min(q[j-1]+1,r[j]+1,r[j-1]+(a[i-1]===c[j-1]?0:1));r=q;}return r[c.length]; };
    if (!wordIsKnown && candidates.length === 0 && key.length >= 4) {
      candidates = Object.keys(knownWords).filter(w => Math.abs(w.length-key.length)<=1 && dist(key,w)<=1 && w!==key).sort((a,c)=>(knownWords[c]||0)-(knownWords[a]||0)).slice(0,3);
    }
    if (wordIsKnown) candidates = [];
    suggestions.innerHTML = '';
    const show = candidates.slice(0,3);
    if (show.length) show.forEach(word => { const btn=document.createElement('button');btn.type='button';btn.className='fw-ac-chip';btn.textContent=word;btn.title='Vorschlag übernehmen';btn.onmousedown=e=>e.preventDefault();btn.onclick=()=>apply(word);suggestions.appendChild(btn); });
    else { b.classList.remove('visible'); return; }
    const rows = records().slice(0,3); history.innerHTML = rows.length ? '<span class="fw-ac-history-title">Lernverlauf</span>'+rows.map(r=>{const total=r.count+r.rejected, pct=total?Math.round(r.rejected/total*100):0;return '<div class="fw-ac-row"><span>'+escapeHtml(r.bad)+' → '+escapeHtml(r.good)+'</span><span class="fw-ac-meter"><i style="width:'+pct+'%"></i></span><small>'+r.rejected+'× zurück</small></div>';}).join('') : '';
    b.classList.add('visible');
    positionBar(el);
  }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function markWord(word) { const k=fold(word); if(k.length>1) state.words[k]=(state.words[k]||0)+1; }
  function dismiss() {
    active = lastApplied = null;
    bar?.classList.remove('visible');
  }

  function replace(el, token, text) {
    if (!token.rich) {
      el.setRangeText(text, token.start, token.end, 'end');
      return;
    }
    token.node.replaceData(token.start, token.end - token.start, text);
    getSelection().collapse(token.node, token.start + text.length);
  }

  function apply(word, space = '', target = active) {
    if (!target) return;
    const { el, token } = target;
    el.focus?.({ preventScroll: true });
    const current = tokenAtCaret(el);
    if (!current || current.start !== token.start || current.node !== token.node || current.word !== token.word) return dismiss();
    const text = word + space;
    replace(el, token, text);
    const key = fold(token.word);
    state.learned[key] = { good: word, count: (state.learned[key]?.count || 0) + 1 };
    markWord(word);
    save();
    el.dispatchEvent(new Event('input', { bubbles: true }));
    lastApplied = { el, key, token, text, at: Date.now() };
  }

  function undo(el, change) {
    if (!change || change.el !== el || Date.now() - change.at > 10000) return false;
    const { token, text, key } = change;
    const end = token.start + text.length;
    if (token.rich) {
      const sel = getSelection();
      if (!sel.isCollapsed || sel.anchorNode !== token.node || sel.anchorOffset !== end) return false;
    } else if (el.selectionStart !== end || el.selectionEnd !== end) return false;
    if ((token.rich ? token.node.data : el.value).slice(token.start, end) !== text) return false;
    replace(el, { ...token, end }, token.word);
    state.rejected[key] = (state.rejected[key] || 0) + 1;
    save();
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  document.addEventListener('focusout', e => {
    if (isTarget(e.target) && !bar?.contains(e.relatedTarget)) dismiss();
  });
  document.addEventListener('input', e => {
    if (!isTarget(e.target)) return;
    dismiss();
    const token = state.enabled && !e.isComposing && tokenAtCaret(e.target);
    if (token) render(e.target, token);
  });
  document.addEventListener('keydown', e => {
    const el = e.target;
    if (!state.enabled || !isTarget(el) || e.defaultPrevented || e.isComposing) return;
    if (e.key === 'Control' || e.key === 'Meta') return;
    const change = lastApplied;
    lastApplied = null;
    if (e.key === 'Backspace' || ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === 'z')) {
      if (undo(el, change)) e.preventDefault();
      return;
    }
    if (e.key !== ' ') return;
    const token = tokenAtCaret(el);
    if (!token) return;
    const key = fold(token.word);
    const lang = state.language || 'auto';
    const models = modelsForLanguage(lang);
    const common = lang === 'auto' ? { ...COMMON.de, ...COMMON.en } : COMMON[lang];
    const learned = state.learned[key]?.good;
    const word = learned && isKnownWord(learned, models) ? learned : common[key];
    if (typeof word === 'string' && !isKnownWord(token.word, models) && !(state.rejected[key] >= 2)) {
      e.preventDefault();
      apply(word, ' ', { el, token });
    } else {
      markWord(token.word);
      save();
    }
  });
})();
