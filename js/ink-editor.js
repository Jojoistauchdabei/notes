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
  shareBody.append(button('Seite per E-Mail teilen','✉ E-Mail',() => window.FederwerkOfficeWriter.emailShareCanvas(activePaneIdx())));
  share.append(shareToggle,shareBody);
  head.append(share);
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
  const pager = make('ink-pages ink-pill', nav);
  function step(n) {
    const idx = activePaneIdx();
    const pages = paneBook(idx)?.pages || [];
    const next = pages[pages.findIndex(p => p.id === panePageId(idx)) + n];
    if (next) gotoPageInPane(next.id, idx);
  }
  const count = document.createElement('span');
  const prev = button('Vorherige Seite', '‹', () => step(-1));
  const next = button('Nächste Seite', '›', () => step(1));
  pager.append(prev,count,next);
  const pagesButton = button('Seitenübersicht umschalten',icon('pages'),e => {
    const idx = activePaneIdx();
    if (narrow.matches) {
      get(idx ? 'pageRailB':'pageRail').classList.toggle('is-collapsed');
    } else toggleRail(idx,e);
  });
  pagesButton.className = 'ink-pill';
  nav.append(pagesButton);
  const side = make('ink-side no-print', view);
  const timer = make('ink-clock',side);
  timer.innerHTML = icon('solid-stopwatch') + '<strong>25:00</strong>';
  const play = button('Timer starten','▶',() => get('focusToggle').click());
  timer.append(play,button('Timer zurücksetzen',icon('solid-refresh'),() => get('focusReset').click()));
  new MutationObserver(() => {
    timer.querySelector('strong').textContent = get('focusTime').textContent;
    play.textContent = get('focusToggle').textContent;
    play.title = get('focusToggle').getAttribute('aria-label');
    play.setAttribute('aria-label',play.title);
    mobileTimer.setAttribute('aria-label','Fokus-Timer, ' + timer.querySelector('strong').textContent);
  }).observe(get('focusTime'), {childList:true});
  const palette = make('ink-palette ink-pill',side);
  const colors = [['Anthrazit','#292738'],['Violett','#a77aef'],['Blau','#478eed'],['Grün','#78b964'],['Gelb','#ffca49'],['Koralle','#ffac9f']];
  const options = make('ink-options no-print',view);
  options.id = 'inkToolOptions';
  options.hidden = true;
  let panels;
  function showOptions(e) { closeMobileTimer(); panels.toggle(options,e.currentTarget,e.detail === 0); }
  const more = button('Weitere Werkzeuge und Import', '•••',showOptions);
  const strokeOptions = button('Stiftstärke und Farben',icon('solid-pen'),showOptions);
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
  const colorOptions = button('Weitere Farben und Einstellungen','•••',showOptions);
  palette.append(colorOptions);
  for (const trigger of [more, strokeOptions, colorOptions]) trigger.setAttribute('aria-controls',options.id);
  const tools = get('toolButtons');
  const image = actions.querySelector('[onclick*="imgFile"]');
  tools.insertBefore(image,tools.querySelector('[data-tool=text]'));
  tools.prepend(get('fingerDrawToggle'));
  tools.append(more);
  options.append(dock.querySelector('.tool-group--colors'), get('eraserMode').closest('.tool-group'));
  options.append(tools.querySelector('[onclick="openCanvasFlow()"]'),actions);
  dock.querySelectorAll('.sep,.tool-group--nav,.tool-group:empty').forEach(el => el.remove());
  dock.querySelectorAll('.tool-group').forEach(el => { if (!el.children.length) el.remove(); });
  const docOptions = make('ink-doc-options no-print',view);
  docOptions.id = 'inkDocumentOptions';
  docOptions.hidden = true;
  docOptions.append(view.querySelector('.book-nav'));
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
    heading.append(button('Neue Seite','+',e => addPageInPane(idx,e)));
    wrapper.append(rail);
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
  function closeMobileTimer(restoreFocus = false) {
    if (!side.classList.contains('timer-open')) return false;
    side.classList.remove('timer-open');
    mobileTimer.setAttribute('aria-expanded','false');
    if (restoreFocus && narrow.matches) mobileTimer.focus();
    return true;
  }
  panels = createInkPanelController([[options,[more,strokeOptions,colorOptions]],[docOptions,[config]]]);
  const cleanup = () => { panels.close(); closeMobileTimer(); };
  document.addEventListener('pointerdown', e => {
    if (!e.target.closest('.ink-options,.ink-doc-options,.ink-nav,.ink-palette,#toolbar')) panels.close();
    if (!e.target.closest('.ink-clock,.ink-mobile-timer')) closeMobileTimer();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && (panels.close(true) || closeMobileTimer(true))) e.preventDefault();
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
    const pos = book.pages.findIndex(p => p.id === panePageId(i));
    count.textContent = (pos+1) + ' / ' + book.pages.length;
    prev.disabled = pos <= 0;
    next.disabled = pos >= book.pages.length-1;
    pagesButton.setAttribute('aria-expanded',String(!get(i ? 'pageRailB':'pageRail').classList.contains('is-collapsed')));
    docOptions.querySelectorAll('.pane-bar').forEach((el,j)=>{el.hidden = i !== j;});
    for (const el of palette.querySelectorAll('[data-color]')) el.setAttribute('aria-pressed',String(el.dataset.color===penColor));
    get('penColor').value = penColor;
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
