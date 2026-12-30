/* One set of drawing controls for Pencil, touch and desktop. Keep the existing
   tool handlers, split panes, page previews and continuous scrolling. */
// Shared non-modal disclosure state: at most one panel is open and every
// visible trigger announces the same state. Keep keyboard focus usable when
// the panel closes without stealing focus from a newly opened dialog.
function createInkPanelController(panels) {
  let open = null, opener = null;
  function sync() {
    for (const [panel, triggers] of panels) {
      panel.hidden = panel !== open;
      for (const trigger of triggers) trigger.setAttribute('aria-expanded', String(panel === open));
    }
  }
  function close(restoreFocus = false) {
    if (!open) return false;
    const target = opener;
    open = opener = null;
    sync();
    if (restoreFocus && target?.isConnected) target.focus();
    return true;
  }
  function toggle(panel, trigger, keyboard = false) {
    if (open === panel) return close(true);
    open = panel;
    opener = trigger;
    sync();
    if (keyboard) panel.querySelector('button:not([disabled]), input:not([disabled]), select:not([disabled])')?.focus();
    return true;
  }
  sync();
  return {toggle, close, contains: element => !!open?.contains(element)};
}

function bindInkDrag(panel, grip, rotate = false) {
  let drag = null;
  const clamp = (n, max) => Math.min(Math.max(0,n),Math.max(0,max));
  // Keep the grip under the pointer while the panel changes axis.
  function place(x,y) {
    const side = Math.min(x,innerWidth-x);
    const end = Math.min(y,innerHeight-y);
    if (rotate && Math.abs(side-end) > 18) panel.classList.toggle('horizontal', end < side);
    if (!rotate && !panel.style.position) {
      // Keep the palette in place when the timer leaves the flex layout.
      panel.parentElement.style.height = panel.offsetHeight + 'px';
    }
    panel.style.position = 'fixed';
    const rect = panel.getBoundingClientRect();
    const handle = grip.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    panel.style.left = clamp(x - (handle.left-rect.left+handle.width/2),innerWidth-rect.width)+'px';
    panel.style.top = clamp(y - (handle.top-rect.top+handle.height/2),innerHeight-rect.height)+'px';
  }
  function reset() {
    if (!rotate) panel.parentElement.style.height = '';
    panel.classList.remove('horizontal');
    panel.style.position = panel.style.left = panel.style.top = '';
  }
  grip.addEventListener('pointerdown',e => {
    if (drag || e.isPrimary === false) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const rect = grip.getBoundingClientRect();
    drag = {id:e.pointerId,x:e.clientX-rect.left-rect.width/2,y:e.clientY-rect.top-rect.height/2};
    try { grip.setPointerCapture(e.pointerId); } catch { /* optional */ }
  });
  grip.addEventListener('pointermove',e => {
    if (drag?.id === e.pointerId) place(e.clientX-drag.x,e.clientY-drag.y);
  });
  for (const type of ['pointerup','pointercancel','lostpointercapture']) grip.addEventListener(type,()=>{drag=null;});
  grip.addEventListener('dblclick',reset);
  grip.addEventListener('keydown',e => {
    if (e.key === 'Enter' || e.key === 'Home') { e.preventDefault(); reset(); return; }
    const direction = {ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16]}[e.key];
    if (!direction) return;
    e.preventDefault();
    const rect = grip.getBoundingClientRect();
    place(rect.left+rect.width/2+direction[0],rect.top+rect.height/2+direction[1]);
  });
  window.addEventListener('resize',()=> {
    if (!panel.style.left) return;
    const rect = grip.getBoundingClientRect();
    if (rect.width && rect.height) place(rect.left+rect.width/2,rect.top+rect.height/2);
  });
}

(() => {
  const view = document.getElementById('viewBook');
  if (!view?.classList.contains('ink-editor')) return;
  const get = id => document.getElementById(id);
  const dock = get('toolbar');
  const head = document.querySelector('.app-header');
  const icon = name => '<svg class="ico" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
  const button = (label, content, action) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.innerHTML = content;
    b.onclick = action;
    return b;
  };
  const make = (cls, parent) => {
    const div = document.createElement('div');
    div.className = cls;
    parent.append(div);
    return div;
  };

  head.querySelector('.app-brand').replaceWith(document.querySelector('.dash-logo').cloneNode(true));
  const tab = make('ink-tab', head);
  const title = document.createElement('input');
  title.setAttribute('aria-label', 'Notizbuch umbenennen');
  title.maxLength = 180;
  title.onchange = () => renameBookInPane(title.value, activePaneIdx());
  title.onkeydown = e => { if (e.key === 'Enter') title.blur(); };
  tab.append(title, button('Zur Bibliothek', '×', showLibrary));
  head.append(button('Neues Notizbuch', '+', createNotebook));
  head.append(document.querySelector('.dash-top-status').cloneNode(true));
  const share = document.createElement('details');
  share.className = 'app-menu ink-share';
  const shareToggle = document.createElement('summary');
  shareToggle.className = 'app-menu-btn';
  shareToggle.setAttribute('aria-label','Teilen und Präsentieren');
  shareToggle.title = 'Teilen und Präsentieren';
  shareToggle.innerHTML = icon('broadcast');
  const shareBody = make('app-menu-body',share);
  shareBody.append(button('Notizbuch als Raster-PDF exportieren','PDF exportieren',() => exportPdfWorkspace()));
  share.append(shareToggle,shareBody);
  head.append(share);
  const aiIcon = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2 6 6 2-6 2-2 6-2-6-6-2 6-2 2-6Z"/><path d="m19 15 1 2 2 1-2 1-1 2-1-2-2-1 2-1 1-2Z"/></svg>';
  head.append(button('KI-Chat öffnen',aiIcon,() => window.toggleHomeChat?.()));
  share.addEventListener('click',e => {
    if (e.target.closest('button')) { share.open = false; shareToggle.focus(); }
  });
  document.addEventListener('pointerdown',e => {
    if (share.open && !share.contains(e.target)) share.open = false;
  });
  document.addEventListener('keydown',e => {
    if (e.key === 'Escape' && share.open) { share.open = false; shareToggle.focus(); }
  });
  head.append(head.querySelector('.app-bar-actions'));
  const nav = document.createElement('div');
  nav.className = 'ink-nav no-print';
  view.prepend(nav);
  const history = make('ink-history ink-pill', nav);
  const actions = dock.querySelector('.tool-group--actions');
  for (const action of [actions.querySelector('[onclick*="FederwerkLive.openDialog"]'),get('presentBtn')]) {
    if (!action) continue;
    action.classList.add('app-menu-item');
    shareBody.append(action);
  }
  history.append(...Array.from(actions.querySelectorAll('button')).slice(0,2));
  nav.prepend(button('Zur Bibliothek', icon('arrow-left'), showLibrary));
  const pagesButton = button('Seitenübersicht umschalten',icon('pages'),e => {
    const idx = activePaneIdx();
    if (narrow.matches) {
      get(idx ? 'pageRailB':'pageRail').classList.toggle('is-collapsed');
    } else toggleRail(idx,e);
  });
  pagesButton.className = 'ink-pill';
  nav.append(pagesButton);
  const side = make('ink-side no-print', view);
  const timer = make('ink-clock',make('ink-clock-slot',side));
  const timerGrip = document.createElement('div');
  timerGrip.className = 'ink-clock-grip';
  timerGrip.tabIndex = 0;
  timerGrip.setAttribute('role','group');
  timerGrip.title = 'Timer verschieben – ziehen oder Pfeiltasten, Doppelklick oder Enter zum Zurücksetzen';
  timerGrip.setAttribute('aria-label',timerGrip.title);
  timerGrip.innerHTML = icon('solid-stopwatch');
  timer.append(timerGrip);
  bindInkDrag(timer,timerGrip);
  const timerValue = button('Timer einstellen','<strong>25:00</strong>',e=>window.openFocusTimerSettings?.(e.currentTarget));
  timerValue.className = 'focus-time-edit';
  timer.append(timerValue);
  const play = button('Timer starten','▶',() => get('focusToggle').click());
  timer.append(play,button('Timer zurücksetzen',icon('solid-refresh'),() => get('focusReset').click()));

  const palette = make('ink-palette ink-pill',side);
  const paletteGrip = button('Farbwerkzeugleiste verschieben – Pfeiltasten, Enter zum Zurücksetzen',icon('grip'),()=>{});
  paletteGrip.className = 'ink-palette-grip';
  palette.append(paletteGrip);
  bindInkDrag(palette, paletteGrip, true);
  const colors = [['Anthrazit','#292738'],['Violett','#a77aef'],['Blau','#478eed'],['Grün','#78b964'],['Gelb','#ffca49'],['Koralle','#ffac9f']];
  const options = make('ink-options no-print',view);
  options.id = 'inkToolOptions';
  options.hidden = true;
  let panels;
  function showOptions(e) { closeMobileTimer(); panels.toggle(options,e.currentTarget,e.detail === 0); }
  const penOptions = make('ink-options ink-pen-options no-print',view);
  penOptions.id = 'inkPenOptions';
  penOptions.hidden = true;
  let penAnchor;
  function placePenOptions() {
    if (penOptions.hidden || !penAnchor) return;
    const r = penAnchor.getBoundingClientRect();
    const clock = timer.getBoundingClientRect();
    const v = window.visualViewport;
    const gap = 8, left = (v?.offsetLeft || 0) + gap, top = (v?.offsetTop || 0) + gap;
    const right = left + (v?.width || innerWidth) - gap * 2;
    const bottom = top + (v?.height || innerHeight) - gap * 2;
    const style = penOptions.style;
    style.maxWidth = (right-left) + 'px';
    style.maxHeight = (bottom-top) + 'px';
    const w = penOptions.offsetWidth, h = penOptions.offsetHeight;
    const x = (r.left+r.right-w)/2, y = (r.top+r.bottom-h)/2;
    const positions = [[x,r.bottom+gap],[x,r.top-h-gap],[r.left-w-gap,y],[r.right+gap,y],
      [clock.left-w-gap,r.bottom+gap],[clock.right+gap,r.bottom+gap],
      [x,clock.bottom+gap],[x,clock.top-h-gap]];
    let best = Infinity;
    for (const [px,py] of positions) {
      const a = Math.max(left,Math.min(right-w,px)), b = Math.max(top,Math.min(bottom-h,py));
      const overlaps = box => box.width && box.height && a < box.right && a+w > box.left && b < box.bottom && b+h > box.top;
      const score = (overlaps(clock) ? 100000 : 0) + (overlaps(r) ? 10000 : 0)
        + Math.hypot(a-x,b-y);
      if (score >= best) continue;
      best = score;
      style.left = a+'px';
      style.top = b+'px';
    }
  }
  function showPenOptions(e) {
    closeMobileTimer();
    penAnchor = e.currentTarget;
    panels.toggle(penOptions,penAnchor,e.detail === 0);
    placePenOptions();
  }
  window.addEventListener('resize',placePenOptions);
  window.visualViewport?.addEventListener('resize',placePenOptions);
  window.visualViewport?.addEventListener('scroll',placePenOptions);
  const positionObserver = new MutationObserver(placePenOptions);
  for (const control of [get('toolbar'),palette,timer]) {
    positionObserver.observe(control,{attributes:true,attributeFilter:['style','class']});
  }
  const more = button('Weitere Werkzeuge und Import', '•••',showOptions);
  const strokeOptions = button('Stiftstärke und Farben',icon('solid-pen'),showPenOptions);
  palette.append(strokeOptions);
  for (const [label,color] of colors) {
    const swatch = button(label,'',() => {
      if (!['pen','marker','text'].includes(tool)) setTool('pen');
      setColor(color);
    });
    swatch.style.setProperty('--swatch',color);
    swatch.dataset.color = color;
    palette.append(swatch);
  }
  const colorOptions = button('Weitere Stifteinstellungen','•••',showPenOptions);
  palette.append(colorOptions);
  more.setAttribute('aria-controls',options.id);
  for (const trigger of [strokeOptions,colorOptions]) trigger.setAttribute('aria-controls',penOptions.id);
  const tools = get('toolButtons');
  const image = actions.querySelector('[onclick*="imgFile"]');
  tools.insertBefore(image,tools.querySelector('[data-tool=text]'));
  tools.prepend(get('fingerDrawToggle'));
  tools.append(more);
  const penBtn = tools.querySelector('[data-tool=pen]');
  penBtn.setAttribute('aria-controls',penOptions.id);
  // Keep the original pen action, adding the contextual settings disclosure.
  penBtn.addEventListener('click',showPenOptions);
  const penLabel = document.createElement('h3');
  penLabel.textContent = 'Stift';
  penOptions.append(penLabel,dock.querySelector('.tool-group--colors'));
  const preciseLabel = document.createElement('label');
  preciseLabel.textContent = 'Stiftstärke (px)';
  const precise = document.createElement('input');
  precise.type = 'number';
  precise.min = get('penSize').min;
  precise.max = get('penSize').max;
  precise.step = '1';
  precise.value = String(penSize);
  precise.setAttribute('aria-label','Exakte Stiftstärke');
  precise.oninput = () => {
    if (!precise.checkValidity() || precise.value === '') return;
    get('penSize').value = precise.value;
    setSize(precise.value);
  };
  precise.onblur = () => { precise.value = String(penSize); };
  get('penSize').addEventListener('input',()=>{ precise.value = get('penSize').value; });
  preciseLabel.append(precise);
  penOptions.append(preciseLabel);
  options.append(get('eraserMode').closest('.tool-group'));
  const voice = get('voiceRecBtn')?.closest('.tool-group');
  if (voice) options.append(voice);
  options.append(actions);
  dock.querySelectorAll('.sep,.tool-group--nav').forEach(el => el.remove());
  dock.querySelectorAll('.tool-group').forEach(el => { if (!el.children.length) el.remove(); });
  const docOptions = make('ink-doc-options no-print',view);
  docOptions.id = 'inkDocumentOptions';
  docOptions.hidden = true;
  const docOptionsTitle = document.createElement('h3');
  docOptionsTitle.textContent = 'Dokument & Seiten';
  const recognition = document.createElement('button');
  recognition.textContent = 'Handschrift prüfen & durchsuchen';
  recognition.onclick = () => { docOptions.hidden = true; window.openHandwriting(); };
  docOptions.append(docOptionsTitle, recognition);
  docOptions.append(view.querySelector('.book-nav'));
  const pageOptions = make('ink-doc-options ink-page-options no-print',view);
  pageOptions.id = 'inkPageOptions';
  pageOptions.hidden = true;
  const pageTitle = document.createElement('h3');
  pageTitle.textContent = 'Seite hinzufügen';
  let pageTarget = 0;
  const pagePicker = get('inkPageFiles');
  pagePicker.addEventListener('click',()=> { pagePicker.dataset.pane = String(pageTarget); });
  pageOptions.append(pageTitle,
    button('Leere Seite hinzufügen','＋ Leere Seite',e => { panels.close(true); addPageInPane(pageTarget,e); }),
    button('Dateien als Seiten importieren','Dateien importieren',() => {
      panels.close(true);
      setActivePane(pageTarget,true);
      pagePicker.click();
    }),
    button('Seiten aus anderem Dokument importieren','Aus Notizbuch importieren',e => { panels.close(true); openDocImportDialog(pageTarget,e); }));
  let pageAnchor;
  function positionPageOptions() {
    if (pageOptions.hidden || !pageAnchor) return;
    const r = pageAnchor.getBoundingClientRect();
    const margin = 10;
    const below = innerHeight-r.bottom-2*margin;
    const above = r.top-2*margin;
    const up = below < pageOptions.scrollHeight && above > below;
    pageOptions.style.maxHeight = Math.max(0,up ? above : below)+'px';
    const left = r.left > innerWidth/2 ? r.right-pageOptions.offsetWidth : r.left;
    pageOptions.style.left = Math.max(margin,Math.min(left,innerWidth-pageOptions.offsetWidth-margin))+'px';
    pageOptions.style.top = (up ? r.top-margin-pageOptions.offsetHeight : r.bottom+margin)+'px';
  }
  window.addEventListener('resize',positionPageOptions);
  const pageTriggers = [];
  function showPageOptions(e,idx) {
    closeMobileTimer();
    pageTarget = idx;
    pageAnchor = e.currentTarget;
    panels.toggle(pageOptions,e.currentTarget,e.detail === 0);
    positionPageOptions();
  }
  const navAddPage = button('Seite hinzufügen','+',e => showPageOptions(e,activePaneIdx()));
  navAddPage.className = 'ink-page-add';
  navAddPage.setAttribute('aria-controls',pageOptions.id);
  pageTriggers.push(navAddPage);
  pagesButton.before(navAddPage);
  for (const pane of view.querySelectorAll('.split-pane')) {
    const idx = Number(pane.dataset.pane);
    const bar = pane.querySelector('.pane-bar');
    docOptions.append(bar);
    bar.addEventListener('focusin',()=>setActivePane(idx));
    const rail = pane.querySelector('.page-rail');
    const wrapper = document.createElement('aside');
    wrapper.className = 'ink-rail no-print';
    rail.replaceWith(wrapper);
    const heading = make('ink-rail-heading',wrapper);
    heading.innerHTML = icon('pages') + '<b>Seiten</b>';
    const add = button('Seite hinzufügen','+ Seite hinzufügen',e => showPageOptions(e,idx));
    add.className = 'ink-rail-add';
    add.setAttribute('aria-controls',pageOptions.id);
    pageTriggers.push(add);
    wrapper.append(add,rail);
  }
  const config = button('Papier, Seiten und geteilte Ansicht',icon('settings'),e=>{
    closeMobileTimer();
    panels.toggle(docOptions,e.currentTarget,e.detail === 0);
  });
  config.setAttribute('aria-controls',docOptions.id);
  nav.firstElementChild.after(config);
  // Mobile keeps the same timer instance; only its container visibility changes.
  timer.id = 'inkFocusTimer';
  const mobileTimer = button('Fokus-Timer', icon('solid-stopwatch'), e => {
    if (!narrow.matches) return;
    if (side.classList.contains('timer-open')) closeMobileTimer(true);
    else {
      panels.close();
      side.classList.add('timer-open');
      mobileTimer.setAttribute('aria-expanded','true');
      if (e.detail === 0) play.focus();
    }
  });
  mobileTimer.className = 'ink-mobile-timer';
  mobileTimer.setAttribute('aria-controls',timer.id);
  mobileTimer.setAttribute('aria-expanded','false');
  nav.append(mobileTimer);
  // Dock the tools between history and page actions. Dragging the grip still
  // detaches the dock, double-clicking it clears its saved position.
  history.after(dock);
  const tip = document.createElement('div');
  tip.id = 'inkToolTip';
  tip.setAttribute('role','tooltip');
  tip.hidden = true;
  document.body.append(tip);
  let hoverTimer;
  function hideTip() {
    clearTimeout(hoverTimer);
    tip.hidden = true;
  }
  function showTip(event) {
    const target = event.target.closest('button');
    if (!target || event.pointerType === 'touch') return;
    hideTip();
    hoverTimer = setTimeout(() => {
      const r = target.getBoundingClientRect();
      if (!r.width || !r.height) return;
      tip.textContent = target.title || target.getAttribute('aria-label') || target.textContent.trim();
      tip.hidden = false;
      tip.style.left = Math.max(6,Math.min(innerWidth-tip.offsetWidth-6,r.left+(r.width-tip.offsetWidth)/2))+'px';
      tip.style.top = (r.bottom+tip.offsetHeight+12 < innerHeight ? r.bottom+6 : r.top-tip.offsetHeight-6)+'px';
    },event.type === 'focusin' ? 0 : 300);
  }
  nav.addEventListener('pointerover',showTip);
  nav.addEventListener('focusin',showTip);
  for (const name of ['pointerout','pointerdown','focusout','click','scroll']) nav.addEventListener(name,hideTip,true);
  window.addEventListener('blur',hideTip);
  window.addEventListener('keydown',e=>{ if(e.key==='Escape') hideTip(); });

  function syncTimer() {
    timer.querySelector('strong').textContent = get('focusTime').textContent;
    play.textContent = get('focusToggle').textContent;
    play.title = get('focusToggle').getAttribute('aria-label');
    play.setAttribute('aria-label',play.title);
    mobileTimer.setAttribute('aria-label','Fokus-Timer, ' + timer.querySelector('strong').textContent);
  }
  document.addEventListener('federwerk:timer-update',syncTimer);
  // A paused or running timer may already have been restored by app.js.
  syncTimer();
  function closeMobileTimer(restoreFocus = false) {
    if (!side.classList.contains('timer-open')) return false;
    side.classList.remove('timer-open');
    mobileTimer.setAttribute('aria-expanded','false');
    if (restoreFocus && narrow.matches) mobileTimer.focus();
    return true;
  }
  panels = createInkPanelController([[options,[more]],[penOptions,[penBtn,strokeOptions,colorOptions]],[docOptions,[config]],[pageOptions,pageTriggers]]);
  const cleanup = () => { panels.close(); closeMobileTimer(); };
  document.addEventListener('pointerdown', e => {
    if (!e.target.closest('.ink-options,.ink-doc-options,.ink-nav,.ink-palette,#toolbar')) panels.close();
    if (!e.target.closest('.ink-clock,.ink-mobile-timer,.focus-timer-dialog')) closeMobileTimer();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !document.querySelector('.focus-timer-dialog[open]') && (panels.close(true) || closeMobileTimer(true))) e.preventDefault();
  });
  view.addEventListener('click',e=>{
    if (e.target.closest('.ink-options button,.ink-doc-options button')) panels.close(panels.contains(document.activeElement));
    if (narrow.matches && e.target.closest('.page-thumb')) {
      e.target.closest('.page-rail')?.classList.add('is-collapsed');
      pagesButton.focus();
    }
  });
  function refresh() {
    const i = activePaneIdx();
    const book = paneBook(i);
    if (!book) return;
    history.firstElementChild.disabled = !undoStack.length;
    history.lastElementChild.disabled = !redoStack.length;
    if (document.activeElement !== title) title.value = book.title;
    pagesButton.setAttribute('aria-expanded',String(!get(i ? 'pageRailB':'pageRail').classList.contains('is-collapsed')));
    docOptions.querySelectorAll('.pane-bar').forEach((el,j)=>{el.hidden = i !== j;});
    for (const el of palette.querySelectorAll('[data-color]')) el.setAttribute('aria-pressed',String(el.dataset.color===penColor));
    get('penColor').value = penColor;
    if (document.activeElement !== precise) precise.value = String(penSize);
    for (const el of tools.querySelectorAll('[data-tool]')) el.setAttribute('aria-pressed',String(el.dataset.tool===tool));
  }
  window.refreshInkEditor = refresh;
  const narrow = matchMedia('(max-width: 800px)');
  function adjustRail() {
    closeMobileTimer();
    if (narrow.matches) {
      for (const id of ['pageRail','pageRailB']) get(id).classList.add('is-collapsed');
    } else applyRailState();
    refresh();
  }
  narrow.addEventListener('change',adjustRail);
  if (narrow.matches) window.federwerkReady.then(adjustRail);
  const changes = new MutationObserver(refresh);
  for (const key of ['statusPage','statusPageB','pageRail','pageRailB','pane0','pane1']) {
    changes.observe(get(key),{attributes:true,attributeFilter:['class'],childList:true});
  }
  new MutationObserver(()=>{ cleanup(); refresh(); if (narrow.matches && view.classList.contains('active')) adjustRail(); }).observe(view,{attributes:true,attributeFilter:['class']});
})();

// Recheck the rendered bounds after docking, viewport changes and reopening.
(function keepFloatingControlsVisible() {
  const controls = document.querySelectorAll('#toolbar,#inkFocusTimer,.ink-palette,.dashboard-timer');
  const viewport = window.visualViewport;
  function fit(el) {
    if (!el.style.left) return;
    const x = viewport?.offsetLeft || 0, y = viewport?.offsetTop || 0;
    const w = viewport?.width || innerWidth, h = viewport?.height || innerHeight;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const header = document.querySelector('.app-header');
    const nav = document.querySelector('.ink-editor.active .ink-nav');
    const top = Math.max(y,nav?.getBoundingClientRect().bottom || header?.getBoundingClientRect().bottom || 0);
    const dx = Math.max(x+6, Math.min(rect.left,x+w-rect.width-6))-rect.left;
    const dy = Math.max(top+6, Math.min(rect.top,y+h-rect.height-6))-rect.top;
    if (Math.abs(dx) > .1) el.style.left = (parseFloat(el.style.left)+dx)+'px';
    if (Math.abs(dy) > .1) el.style.top = (parseFloat(el.style.top)+dy)+'px';
  }
  const resize = new ResizeObserver(entries => entries.forEach(entry => fit(entry.target)));
  const move = new MutationObserver(entries => {
    move.disconnect();
    for (const el of new Set(entries.map(entry => entry.target))) fit(el);
    controls.forEach(observeMove);
  });
  const observeMove = el => move.observe(el,{attributes:true,attributeFilter:['style']});
  controls.forEach(el => {
    resize.observe(el);
    observeMove(el);
  });
  const update = () => controls.forEach(fit);
  window.addEventListener('resize',update);
  viewport?.addEventListener('resize',update);
  viewport?.addEventListener('scroll',update);
})();
