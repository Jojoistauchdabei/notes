import { test, expect, beforeAll, afterAll } from 'bun:test'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import * as T from './themes.ts'

/* -------------------------------------------------------------------------
 * Original js/themes.js in einem minimalen DOM-Stub laden (nur Tests).
 * Damit prüfen wir Katalog, Fallbacks, apply/setScheme/preview/current
 * gegen das echte Verhalten – ohne jsdom.
 * ---------------------------------------------------------------------- */

interface Harness {
  api: any
  root: any
  storage: Map<string, string>
  elements: Map<string, any>
  reset: () => void
  restore: () => void
}

function makeEl(tag: string): any {
  const el: any = {
    tagName: tag,
    id: '',
    rel: '',
    href: '',
    className: '',
    textContent: '',
    title: '',
    type: '',
    attrs: {} as Record<string, string>,
    setAttribute(k: string, v: unknown) {
      el.attrs[k] = String(v)
      if (k === 'id') el.id = String(v)
      if (k === 'href') el.href = String(v)
    },
    getAttribute(k: string) {
      if (k in el.attrs) return el.attrs[k]
      return k === 'href' ? el.href : null
    },
    appendChild() {},
    addEventListener() {},
    classList: { add() {}, remove() {}, contains() { return false }, toggle() {} },
    querySelector() { return null },
    querySelectorAll() { return [] },
    focus() {},
  }
  el.parentNode = { removeChild(child: any) { elements.delete(child.id) } }
  return el
}

let elements = new Map<string, any>()

function loadOriginal(): Harness {
  const g = globalThis as any
  const saved = {
    window: g.window,
    document: g.document,
    localStorage: g.localStorage,
    location: g.location,
    FederwerkThemes: g.FederwerkThemes,
  }

  elements = new Map<string, any>()
  const root: any = {
    attrs: {} as Record<string, string>,
    getAttribute(k: string) { return k in root.attrs ? root.attrs[k] : null },
    setAttribute(k: string, v: unknown) { root.attrs[k] = String(v) },
    classList: { add() {}, remove() {}, contains() { return false }, toggle() {} },
  }
  const storage = new Map<string, string>()
  const localStorage = {
    getItem(k: string) { return storage.has(k) ? storage.get(k)! : null },
    setItem(k: string, v: unknown) { storage.set(k, String(v)) },
    removeItem(k: string) { storage.delete(k) },
  }
  const doc = {
    documentElement: root,
    head: { appendChild(el: any) { if (el.id) elements.set(el.id, el) } },
    body: { appendChild() {} },
    getElementById(id: string) { return elements.get(id) || null },
    createElement(tag: string) { return makeEl(tag) },
    querySelector() { return null },
    querySelectorAll() { return [] },
    addEventListener() {},
    readyState: 'complete',
  }

  g.window = g
  g.document = doc
  g.localStorage = localStorage
  // pathname ohne Slash -> base() liefert './' wie applyData-Default.
  g.location = { search: '', pathname: 'index.html' }

  const require = createRequire(import.meta.url)
  require('../../reference/themes.js')
  const api = g.FederwerkThemes

  return {
    api,
    root,
    storage,
    elements,
    reset() {
      root.attrs = {}
      storage.clear()
    },
    restore() {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete g[k]
        else g[k] = v
      }
    },
  }
}

let h: Harness

beforeAll(() => {
  h = loadOriginal()
})

afterAll(() => {
  h.restore()
})

/* -------------------------------------------------------------------------
 * Erwartete Katalogwerte, 1:1 aus js/themes.js kopiert.
 * ---------------------------------------------------------------------- */

interface ExpectedTheme {
  id: string
  name: string
  file: string
  desc: string
  sw: string[]
  noAdapter: boolean
}

const EXPECTED: ExpectedTheme[] = [
  { id: 'papier', name: 'Papier', file: 'papier', noAdapter: true, desc: 'Federwerks Original: warmes Papier, Ocker, Serifenschrift.', sw: ['#faf6ee', '#8b5a2b', '#c9a87c', '#654321', '#2a1a0e'] },
  { id: '01-crayon', name: 'Buntstift', file: '01-crayon', noAdapter: false, desc: 'Dicke Konturen, schiefe Ecken, Buntpapier.', sw: ['#fff3cf', '#e2574c', '#f7a325', '#2a6f97', '#2f2a26'] },
  { id: '02-terminal', name: 'Phosphor-Terminal', file: '02-terminal', noAdapter: false, desc: 'Monospace, Scanlines, Phosphorgruen.', sw: ['#05080a', '#33ff99', '#ffb000', '#1f5c3d', '#0a120e'] },
  { id: '03-zen', name: 'Zen / Mu', file: '03-zen', noAdapter: false, desc: 'Haarlinien statt Kisten, viel Weissraum.', sw: ['#f6f5f2', '#ffffff', '#8d9187', '#dcdad3', '#3c3f3a'] },
  { id: '04-neobrutalism', name: 'Neo-Brutalismus', file: '04-neobrutalism', noAdapter: false, desc: '3 Pixel schwarz, harte Schlagschatten, laut.', sw: ['#fdf6e3', '#000000', '#ff4d00', '#0047ff', '#ffe600'] },
  { id: '05-editorial', name: 'Editorial', file: '05-editorial', noAdapter: false, desc: 'Magazinlayout, Serifenschrift, ein Rot.', sw: ['#f7f3ea', '#1a1713', '#a8232b', '#d9d0bd', '#6b6252'] },
  { id: '06-neonglass', name: 'Neon-Glas', file: '06-neonglass', noAdapter: false, desc: 'Glasflaechen, Verlaufskanten, Neonlicht.', sw: ['#07070f', '#14162a', '#22d3ee', '#a855f7', '#f472b6'] },
  { id: '07-blueprint', name: 'Blueprint', file: '07-blueprint', noAdapter: false, desc: 'Konstruktionsplan: Raster, Eckmarken, Cyan.', sw: ['#0a2340', '#123a63', '#7fd4ff', '#ffffff', '#c9e6ff'] },
  { id: '08-botanical', name: 'Botanisch', file: '08-botanical', noAdapter: false, desc: 'Creme, Blattgruen, Terrakotta, weiche Formen.', sw: ['#f2efe1', '#2f4f3a', '#b5643c', '#8a9a6b', '#d9cfae'] },
  { id: '09-retro90s', name: 'Skeuomorph 90er', file: '09-retro90s', noAdapter: false, desc: 'Erhabene Knoepfe, Navy-Titelleiste, Tahoma.', sw: ['#c0c0c0', '#000080', '#ffffff', '#008080', '#808080'] },
  { id: '10-swiss', name: 'Swiss / Raster', file: '10-swiss', noAdapter: false, desc: 'Helvetica, Schwarzweiss, ein Rot, Disziplin.', sw: ['#ffffff', '#000000', '#e30613', '#f2f2f2', '#767676'] },
  { id: '11-feldnotiz', name: 'Feldnotiz', file: '11-feldnotiz', noAdapter: false, desc: 'Mix 01+02+07+08, sanft: Botanik traegt.', sw: ['#f4efe0', '#2f4030', '#b5643c', '#4a6f8a', '#d9cfb4'] },
  { id: '12-herbarium', name: 'Herbarium', file: '12-herbarium', noAdapter: false, desc: 'Mix 01+02+07+08, ausgewogen und warm.', sw: ['#f0ebdc', '#2f4f3a', '#b0603a', '#4a6f8a', '#1d3b5c'] },
  { id: '13-feldlabor', name: 'Feldlabor', file: '13-feldlabor', noAdapter: false, desc: 'Mix 01+02+07+08, krassig: Plan um Papier.', sw: ['#0e2c4c', '#f7f1e2', '#b0603a', '#7fd4ff', '#2f4f3a'] },
  { id: '14-werkbank', name: 'Werkbank', file: '14-werkbank', noAdapter: false, desc: 'Mix 01+02+07+08, komplett dunkel und warm.', sw: ['#07120c', '#0e1a12', '#e8a15c', '#8fb98a', '#c96f4a'] },
  { id: '15-werkstattpapier', name: 'Werkstattpapier', file: '15-werkstattpapier', noAdapter: false, desc: 'Mix 01+02+07+08, handwerklich und hell.', sw: ['#fff6d9', '#3f5c3a', '#e2574c', '#2a6f97', '#f0d9a8'] },
  { id: '16-liquidglass', name: 'Liquid Glass', file: '16-liquidglass', noAdapter: false, desc: 'Apfels Liquid Glass: milchige Glaeser, Lichtkanten, Pastellnebel.', sw: ['#dfe9f7', '#0a84ff', '#bf5af2', '#ffffff', '#101828'] },
]

const CSS_DIR = path.resolve(import.meta.dir, '../../reference/themes-css')

function readBlock(css: string, selector: string): string {
  const start = css.indexOf(selector)
  if (start < 0) throw new Error(`selector missing: ${selector}`)
  const open = css.indexOf('{', start)
  let depth = 0
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i)
  }
  throw new Error(`unclosed: ${selector}`)
}

function parseVars(block: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of block.split(';')) {
    const raw = part.trim()
    if (!raw || !raw.startsWith('--')) continue
    const i = raw.indexOf(':')
    if (i < 0) continue
    out[raw.slice(0, i).trim()] = raw.slice(i + 1).trim().replace(/\s+/g, ' ')
  }
  return out
}

function cssVars(id: string): { light: Record<string, string>, dark: Record<string, string> } {
  const raw = fs.readFileSync(path.join(CSS_DIR, `${id}.css`), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  return {
    light: parseVars(readBlock(raw, `:root[data-theme="${id}"] {`)),
    dark: parseVars(readBlock(raw, `:root[data-theme="${id}"][data-scheme="dark"] {`)),
  }
}

/* -------------------------------------------------------------------------
 * Katalog
 * ---------------------------------------------------------------------- */

test('catalog: 17 Themes, IDs/Namen/Dateien/Beschreibungen/Farben exakt', () => {
  expect(T.THEMES.length).toBe(17)
  expect(T.THEMES.map((t) => t.id)).toEqual(EXPECTED.map((t) => t.id))
  expect(T.THEMES[0].id).toBe('papier')
  expect(T.THEMES[0].group).toBe('Standard')
  expect(T.THEMES.slice(1).every((t) => t.group === 'Designs')).toBe(true)

  for (const e of EXPECTED) {
    const t = T.byId(e.id)
    expect(t).not.toBeNull()
    expect(t!.name).toBe(e.name)
    expect(t!.file).toBe(e.file)
    expect(t!.desc).toBe(e.desc)
    expect(t!.sw).toEqual(e.sw)
    expect(Boolean(t!.noAdapter)).toBe(e.noAdapter)
  }

  const orig = h.api.list()
  expect(orig.length).toBe(T.THEMES.length)
  for (let i = 0; i < orig.length; i++) {
    const o = orig[i]
    const m = T.THEMES[i]
    expect(o.id).toBe(m.id)
    expect(o.name).toBe(m.name)
    expect(o.file).toBe(m.file)
    expect(o.desc).toBe(m.desc)
    expect(o.sw).toEqual([...m.sw])
    expect(Boolean(o.noAdapter)).toBe(Boolean(m.noAdapter))
  }
})

test('catalog: byId/list/groups', () => {
  expect(T.byId('01-crayon')!.name).toBe('Buntstift')
  expect(T.byId('nope')).toBeNull()
  expect(T.byId('')).toBeNull()
  expect(T.byId(null)).toBeNull()

  const a = T.list()
  const b = T.list()
  expect(a).not.toBe(b)
  a.pop()
  expect(T.list().length).toBe(17)

  const g = T.groups()
  expect(g.map((x) => x.label)).toEqual(['Standard', 'Designs'])
  expect(g[0].items.map((x) => x.id)).toEqual(['papier'])
  expect(g[1].items.length).toBe(16)
})

test('constants match js/themes.js', () => {
  expect(T.STORE).toBe('fw-theme')
  expect(T.STORE_SCHEME).toBe('fw-scheme')
  expect(T.SHARED).toBe('css/themes/_shared.css')
  expect(T.THEMES_DIR).toBe('css/themes/')
  expect(T.DEFAULT_ID).toBe('papier')
  expect(T.DEFAULT_SCHEME).toBe('auto')
  expect(T.THEME_ATTRIBUTE).toBe('data-theme')
  expect(T.SCHEME_ATTRIBUTE).toBe('data-scheme')
  expect(T.LINK_IDS).toEqual({ shared: 'fw-theme-shared', theme: 'fw-theme-css' })
  expect(T.THEME_SCHEMES.map((s) => [s.id, s.label])).toEqual([
    ['auto', 'Wie das System'],
    ['light', 'Hell'],
    ['dark', 'Dunkel'],
  ])
  expect(T.UI_CLASSES.swatch).toBe('fw-theme-sw')
  expect(T.UI_CLASSES.item).toBe('fw-theme-item')
  expect(T.UI_CLASSES.picked).toBe('picked')
})

/* -------------------------------------------------------------------------
 * CSS-Variablen (aus css/themes/<id>.css)
 * ---------------------------------------------------------------------- */

test('THEME_VARIABLES: Light/Dark-Blöcke exakt aus den Theme-Dateien', () => {
  for (const e of EXPECTED) {
    const fromCss = cssVars(e.id)
    expect(T.THEME_VARIABLES[e.id].light).toEqual(fromCss.light)
    expect(T.THEME_VARIABLES[e.id].dark).toEqual(fromCss.dark)
  }
})

test('jedes Design setzt die Kern-Tokens in beiden Schemata', () => {
  for (const e of EXPECTED) {
    if (e.id === 'papier') continue
    for (const scheme of ['light', 'dark'] as const) {
      for (const token of T.DESIGN_TOKENS) {
        expect(T.THEME_VARIABLES[e.id][scheme][token]).toBeString()
        expect(T.THEME_VARIABLES[e.id][scheme][token].length).toBeGreaterThan(0)
      }
    }
  }
})

test('dunkel-first-Themes: letzte Deklaration gewinnt (wie im Browser)', () => {
  expect(T.THEME_VARIABLES['02-terminal'].light['--bg']).toBe('#eef2ee')
  expect(T.THEME_VARIABLES['02-terminal'].dark['--bg']).toBe('#05080a')
  expect(T.THEME_VARIABLES['06-neonglass'].light['--bg']).toBe('#eef1fb')
  expect(T.THEME_VARIABLES['06-neonglass'].dark['--bg']).toBe('#07070f')
  expect(T.THEME_VARIABLES['07-blueprint'].light['--bg']).toBe('#eaf4ff')
  expect(T.THEME_VARIABLES['07-blueprint'].dark['--bg']).toBe('#0a2340')
  expect(T.THEME_VARIABLES['14-werkbank'].light['--bg']).toBe('#f2efe2')
  expect(T.THEME_VARIABLES['16-liquidglass'].light['--glass-blur']).toBeString()
})

test('papier: Dark merged Light-Basis + Dark-Overrides', () => {
  const dark = T.tokensFor('papier', 'dark')
  expect(dark['--ink']).toBe('#f8fafc')
  expect(dark['--bg']).toBe('var(--app-bg)')
  expect(dark['--app-bg']).toBe('#0f172a')
  expect(dark['--paper-bg']).toBe('#ffffff')
  expect(T.tokensFor('papier', 'light')['--ink']).toBe('#0f172a')
  expect(T.tokenValue('papier', '--ink', 'dark')).toBe('#f8fafc')
  expect(T.tokenValue('papier', '--missing', 'dark')).toBeNull()
})

test('ADAPTER_VARIABLES entsprechen _shared.css', () => {
  const raw = fs.readFileSync(path.join(CSS_DIR, '_shared.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const vars = parseVars(readBlock(raw, ':root[data-theme]:not([data-theme="papier"]) {'))
  expect(T.ADAPTER_VARIABLES).toEqual(vars)
  expect(T.ADAPTER_SELECTOR).toBe(':root[data-theme]:not([data-theme="papier"])')
})

/* -------------------------------------------------------------------------
 * Normalisierung / Legacy / Fallbacks
 * ---------------------------------------------------------------------- */

test('normalizeId/resolve: Papier-Fallback wie apply() im Original', () => {
  expect(T.normalizeId('papier')).toBe('papier')
  expect(T.normalizeId('01-crayon')).toBe('01-crayon')
  expect(T.normalizeId('')).toBe('papier')
  expect(T.normalizeId('nope')).toBe('papier')
  expect(T.normalizeId(null)).toBe('papier')
  expect(T.normalizeId(undefined)).toBe('papier')
  expect(T.normalizeId(42)).toBe('papier')
  expect(T.normalizeId(' 01-crayon ')).toBe('papier')
  expect(T.normalizeId('PAPIER')).toBe('papier')

  expect(T.LEGACY_MAP).toEqual({ '': 'papier' })
  expect(T.resolve('nope').id).toBe('papier')
  expect(T.resolve(undefined).id).toBe('papier')
  expect(T.resolve('01-crayon').id).toBe('01-crayon')

  for (const id of ['', 'nope', 'PAPIER', '01-crayon', undefined, null]) {
    expect(T.apply(id as any).id).toBe(h.api.apply(id).id)
  }
})

test('savedTheme/activeTheme', () => {
  expect(T.savedTheme('01-crayon')).toBe('01-crayon')
  expect(T.savedTheme('nope')).toBe('papier')
  expect(T.savedTheme('')).toBe('papier')
  expect(T.savedTheme(null)).toBe('papier')
  expect(T.activeTheme('02-terminal', '01-crayon')).toBe('02-terminal')
  expect(T.activeTheme('nope', '01-crayon')).toBe('01-crayon')
  expect(T.activeTheme(undefined, 'nope')).toBe('papier')
})

/* -------------------------------------------------------------------------
 * Helligkeit
 * ---------------------------------------------------------------------- */

test('Scheme-Param: hell/light, dunkel/dark, auto/system', () => {
  expect(T.schemeFromParam('hell')).toBe('light')
  expect(T.schemeFromParam('HELL')).toBe('light')
  expect(T.schemeFromParam('light')).toBe('light')
  expect(T.schemeFromParam('dunkel')).toBe('dark')
  expect(T.schemeFromParam('dark')).toBe('dark')
  expect(T.schemeFromParam('auto')).toBe('auto')
  expect(T.schemeFromParam('system')).toBe('auto')
  expect(T.schemeFromParam('')).toBeNull()
  expect(T.schemeFromParam('foo')).toBeNull()
  expect(T.schemeFromParam(undefined)).toBeNull()
  expect(T.LEGACY_SCHEME_MAP).toEqual({ hell: 'light', light: 'light', dunkel: 'dark', dark: 'dark', auto: 'auto', system: 'auto' })
})

test('normalizeScheme/savedScheme/resolveScheme wie applyScheme/resolveScheme', () => {
  expect(T.normalizeScheme('light')).toBe('light')
  expect(T.normalizeScheme('dark')).toBe('dark')
  expect(T.normalizeScheme('auto')).toBe('auto')
  expect(T.normalizeScheme('hell')).toBe('auto')
  expect(T.normalizeScheme('dark ')).toBe('auto')
  expect(T.normalizeScheme(null)).toBe('auto')
  expect(T.savedScheme('dark')).toBe('dark')
  expect(T.savedScheme('auto')).toBe('auto')
  expect(T.savedScheme('hell')).toBe('auto')

  expect(T.resolveScheme('light', true)).toBe('light')
  expect(T.resolveScheme('dark', false)).toBe('dark')
  expect(T.resolveScheme('auto', false)).toBe('light')
  expect(T.resolveScheme('auto', true)).toBe('dark')
  expect(T.resolveScheme('hell', true)).toBe('dark')
  expect(T.resolveScheme(undefined, false)).toBe('light')

  expect(T.activeScheme('hell', 'dark')).toBe('light')
  expect(T.activeScheme('nope', 'dark')).toBe('dark')
  expect(T.activeScheme(undefined, 'nope')).toBe('auto')
})

test('setScheme matches original applyScheme side effects', () => {
  h.reset()
  h.api.setScheme('hell')
  expect(h.root.attrs['data-scheme']).toBe('light')
  expect(h.storage.get('fw-scheme')).toBe('auto')
  expect(T.schemeData('hell')).toMatchObject({
    scheme: 'auto',
    effectiveScheme: 'light',
    attributes: { 'data-scheme': 'light' },
    storage: { key: 'fw-scheme', value: 'auto' },
  })

  h.reset()
  h.api.setScheme('dark')
  expect(h.root.attrs['data-scheme']).toBe('dark')
  expect(h.storage.get('fw-scheme')).toBe('dark')
  expect(T.setScheme('dark', { systemDark: false })).toMatchObject({
    scheme: 'dark',
    effectiveScheme: 'dark',
    storage: { key: 'fw-scheme', value: 'dark' },
  })

  h.reset()
  h.api.setScheme('auto')
  expect(h.root.attrs['data-scheme']).toBe('light')
  expect(h.storage.get('fw-scheme')).toBe('auto')
  expect(T.schemeData('auto', { systemDark: true })).toMatchObject({
    scheme: 'auto',
    effectiveScheme: 'dark',
    storage: { key: 'fw-scheme', value: 'auto' },
  })
})

/* -------------------------------------------------------------------------
 * apply / applyData / preview / current
 * ---------------------------------------------------------------------- */

test('applyData: Design mit Adapter, Theme-CSS und Persistenz', () => {
  const d = T.applyData('01-crayon', { scheme: 'dark' })
  expect(d.id).toBe('01-crayon')
  expect(d.name).toBe('Buntstift')
  expect(d.theme).toBe(T.byId('01-crayon'))
  expect(d.scheme).toBe('dark')
  expect(d.effectiveScheme).toBe('dark')
  expect(d.attributes).toEqual({ 'data-theme': '01-crayon', 'data-scheme': 'dark' })
  expect(d.stylesheets).toEqual(['./css/themes/_shared.css', './css/themes/01-crayon.css'])
  expect(d.removeStylesheets).toEqual([])
  expect(d.linkIds).toEqual({ shared: 'fw-theme-shared', theme: 'fw-theme-css' })
  expect(d.storage).toEqual({ key: 'fw-theme', value: '01-crayon' })
})

test('applyData: Papier ohne Adapter, Storage wird weggeräumt', () => {
  const d = T.applyData('papier', { scheme: 'light' })
  expect(d.stylesheets).toEqual(['./css/themes/papier.css'])
  expect(d.removeStylesheets).toEqual(['fw-theme-shared'])
  expect(d.linkIds).toEqual({ shared: null, theme: 'fw-theme-css' })
  expect(d.storage).toEqual({ key: 'fw-theme', value: null })
  expect(d.effectiveScheme).toBe('light')
})

test('applyData: unbekannt -> Papier, preview persistiert nicht, base', () => {
  expect(T.applyData('nope').id).toBe('papier')
  expect(T.applyData('nope').storage!.value).toBeNull()

  const p = T.preview('02-terminal', 'hell')
  expect(p.id).toBe('02-terminal')
  expect(p.effectiveScheme).toBe('light')
  expect(p.storage).toBeNull()
  expect(p.attributes).toEqual({ 'data-theme': '02-terminal', 'data-scheme': 'light' })

  const keep = T.preview(undefined, 'dark', { current: '03-zen' })
  expect(keep.id).toBe('03-zen')
  expect(keep.attributes['data-scheme']).toBe('dark')

  const base = T.applyData('01-crayon', { base: '/app/' })
  expect(base.stylesheets).toEqual(['/app/css/themes/_shared.css', '/app/css/themes/01-crayon.css'])
  expect(T.applyData('01-crayon', { persist: false }).storage).toBeNull()
  expect(T.basePath(undefined)).toBe('./')
  expect(T.basePath('/x/')).toBe('/x/')
})

test('apply/applyData stimmen mit Original-Attributen und Link-IDs überein', () => {
  h.reset()
  h.api.apply('01-crayon')
  expect(h.root.attrs['data-theme']).toBe('01-crayon')
  expect(h.elements.has('fw-theme-shared')).toBe(true)
  expect(h.elements.get('fw-theme-css').getAttribute('href')).toBe('./css/themes/01-crayon.css')
  expect(h.storage.get('fw-theme')).toBe('01-crayon')
  const ours = T.applyData('01-crayon')
  expect(ours.attributes['data-theme']).toBe(h.root.attrs['data-theme'])
  expect(ours.stylesheets[1]).toBe(h.elements.get('fw-theme-css').getAttribute('href'))
  expect(ours.storage!.value).toBe(h.storage.get('fw-theme'))

  h.reset()
  h.api.apply('papier')
  expect(h.elements.has('fw-theme-shared')).toBe(false)
  expect(h.elements.get('fw-theme-css').getAttribute('href')).toBe('./css/themes/papier.css')
  expect(h.storage.has('fw-theme')).toBe(false)
  const paper = T.applyData('papier')
  expect(paper.removeStylesheets).toEqual(['fw-theme-shared'])
  expect(paper.stylesheets).toEqual(['./css/themes/papier.css'])
  expect(paper.storage!.value).toBeNull()
})

test('preview matches original preview (kein Persistieren)', () => {
  h.reset()
  h.api.setScheme('dark')
  h.api.preview('02-terminal', 'hell')
  expect(h.root.attrs['data-theme']).toBe('02-terminal')
  expect(h.root.attrs['data-scheme']).toBe('light')
  expect(h.storage.has('fw-theme')).toBe(false)
  expect(h.storage.get('fw-scheme')).toBe('dark')

  const p = T.preview('02-terminal', 'hell')
  expect(p.attributes).toEqual({
    'data-theme': h.root.attrs['data-theme'],
    'data-scheme': h.root.attrs['data-scheme'],
  })
  expect(p.storage).toBeNull()
})

test('current() Fallbacks und Übereinstimmung nach apply/setScheme', () => {
  h.reset()
  h.api.apply('03-zen')
  h.api.setScheme('dark')
  const o = h.api.current()
  expect(T.current({ theme: o.id, scheme: o.scheme, effectiveScheme: o.effectiveScheme })).toEqual(o)

  h.reset()
  h.api.apply('nope')
  h.api.setScheme('auto')
  const o2 = h.api.current()
  expect(T.current({ theme: 'nope', scheme: o2.scheme, effectiveScheme: o2.effectiveScheme })).toEqual(o2)
  expect(o2.id).toBe('papier')
  expect(T.current({ theme: 'nope' }).id).toBe('papier')
  expect(T.current({ effectiveScheme: 'weird' }).effectiveScheme).toBe('light')
})

/* -------------------------------------------------------------------------
 * CSS-Ausgabe
 * ---------------------------------------------------------------------- */

test('cssRule/cssText: Selektoren und Tokens', () => {
  const light = T.cssRule('01-crayon', 'light')
  expect(light.startsWith(':root[data-theme="01-crayon"] {')).toBe(true)
  expect(light).toContain('--bg: #ffeeba;')
  expect(light).toContain('--font-body: \'Comic Sans MS\'')

  const dark = T.cssRule('01-crayon', 'dark')
  expect(dark.startsWith(':root[data-theme="01-crayon"][data-scheme="dark"] {')).toBe(true)
  expect(dark).toContain('--bg: #2b2622;')

  const both = T.cssText('16-liquidglass')
  expect(both).toContain(':root[data-theme="16-liquidglass"] {')
  expect(both).toContain('[data-scheme="dark"] {')
  expect(both).toContain('--glass-blur:')

  expect(T.cssRule('nope', 'light').startsWith(':root[data-theme="papier"] {')).toBe(true)
})

test('default export exposes the full API', () => {
  expect(T.default.THEMES).toBe(T.THEMES)
  expect(T.default.byId).toBe(T.byId)
  expect(T.default.applyData).toBe(T.applyData)
  expect(T.default.cssText).toBe(T.cssText)
  expect(T.FederwerkThemes.groups).toBe(T.groups)
})
