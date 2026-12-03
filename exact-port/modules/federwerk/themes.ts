/* Federwerk – Theme-/Design-Katalog (DOM-frei, ESM).
 *
 * Port von js/themes.js (window.FederwerkThemes) plus den Design-Tokens aus
 * css/themes/<id>.css. Der Katalog ist die einzige Quelle für IDs, Namen,
 * Beschreibungen, Vorschaufarben und die Hell/Dunkel-Variablen; die Exact-App
 * bekommt alles als reine Daten und setzt selbst Attribute/Stylesheets.
 *
 * Quelle/Verhalten:
 * - 17 Einträge: Standard "papier" + 16 Design-Themes. Reihenfolge wie in
 *   js/themes.js (Papier steht vorn).
 * - `noAdapter: true` nur bei "papier": dort wird css/themes/_shared.css
 *   nicht geladen (und ein vorhandener Adapter-Link entfernt), weil
 *   css/styles.css den Papier-Look bereits vollständig beschreibt.
 * - Hell/Dunkel: jede Design-Datei definiert zuerst den Light-Block
 *   `:root[data-theme="<id>"]` und danach `[data-scheme="dark"]`. Bei
 *   dunkel-first-Themes (Terminal, Neon-Glas, Blueprint, Werkbank) stehen im
 *   Light-Block erst dunkle Werte und am Ende die hellen Overrides; beim
 *   Einlesen gewinnt deshalb – wie im Browser – die letzte Deklaration.
 * - `THEME_VARIABLES` hält beide Blöcke als Rohtokens. `tokensFor(id, 'dark')`
 *   merged zusätzlich den Light-Block darunter, damit auch Papier (dessen
 *   Dark-Block nur die abweichenden Werte setzt) vollständig ist.
 *
 * Bewusst KEIN DOM/window/document/localStorage: `applyData` beschreibt nur,
 * welche Attribute, Link-IDs, Stylesheets und Storage-Schlüssel die App
 * setzen soll. Die Auswahl-Dialog-Funktionen aus js/themes.js
 * (openPicker/togglePicker/closePicker) sind UI und bleiben Sache der App.
 */

/** localStorage-Schlüssel (wie js/themes.js). */
export const STORE = 'fw-theme'
export const STORE_SCHEME = 'fw-scheme'

/** Stylesheet-Pfade relativ zur App-Basis. */
export const SHARED = 'css/themes/_shared.css'
export const THEMES_DIR = 'css/themes/'

export const DEFAULT_ID = 'papier'
export const DEFAULT_SCHEME = 'auto'

export const THEME_ATTRIBUTE = 'data-theme'
export const SCHEME_ATTRIBUTE = 'data-scheme'

/** Link-IDs, an denen die App die Stylesheets austauscht. */
export const LINK_IDS = {
  shared: 'fw-theme-shared',
  theme: 'fw-theme-css',
} as const

/** Klassen aus dem Auswahl-Dialog (js/themes.js), damit die App dieselbe
 * Markup-Sprache verwenden kann. */
export const UI_CLASSES = {
  button: 'mini-button fw-theme-btn',
  modal: 'editor-modal fw-theme-modal',
  close: 'mini-button fw-theme-close',
  body: 'fw-theme-body',
  schemes: 'fw-theme-schemes',
  scheme: 'mini-button fw-theme-scheme',
  list: 'fw-theme-list',
  item: 'fw-theme-item',
  swatch: 'fw-theme-sw',
  meta: 'fw-theme-meta',
  name: 'fw-theme-name',
  desc: 'fw-theme-desc',
  picked: 'picked',
} as const

export const GROUP_STANDARD = 'Standard'
export const GROUP_DESIGNS = 'Designs'

export type SchemeChoice = 'light' | 'dark' | 'auto'
export type EffectiveScheme = 'light' | 'dark'

export interface SchemeOption {
  id: SchemeChoice
  label: string
}

/** Reihenfolge/Labels wie im Auswahl-Dialog von js/themes.js. */
export const THEME_SCHEMES: readonly SchemeOption[] = [
  { id: 'auto', label: 'Wie das System' },
  { id: 'light', label: 'Hell' },
  { id: 'dark', label: 'Dunkel' },
]

/** Theme-Eintrag – Felder exakt wie `LIST` in js/themes.js, plus `group`
 * für die Gruppierung im Katalog. */
export interface Theme {
  id: string
  name: string
  file: string
  desc: string
  sw: readonly string[]
  noAdapter?: boolean
  group: string
}

/** CSS-Custom-Properties als reines Record (Name inkl. `--`). */
export interface ThemeVariables {
  readonly [name: string]: string
}

export interface ThemeVariant {
  light: ThemeVariables
  dark: ThemeVariables
}

export interface ThemeGroup {
  label: string
  items: Theme[]
}

/** Katalog (17 Themes). ids/namen/desc/sw sind unverändert aus themes.js. */
export const THEMES: readonly Theme[] = [
  { id: 'papier', name: 'Papier', file: 'papier', noAdapter: true, desc: 'Federwerks Original: warmes Papier, Ocker, Serifenschrift.', sw: ['#faf6ee', '#8b5a2b', '#c9a87c', '#654321', '#2a1a0e'], group: GROUP_STANDARD },
  { id: '01-crayon', name: 'Buntstift', file: '01-crayon', desc: 'Dicke Konturen, schiefe Ecken, Buntpapier.', sw: ['#fff3cf', '#e2574c', '#f7a325', '#2a6f97', '#2f2a26'], group: GROUP_DESIGNS },
  { id: '02-terminal', name: 'Phosphor-Terminal', file: '02-terminal', desc: 'Monospace, Scanlines, Phosphorgruen.', sw: ['#05080a', '#33ff99', '#ffb000', '#1f5c3d', '#0a120e'], group: GROUP_DESIGNS },
  { id: '03-zen', name: 'Zen / Mu', file: '03-zen', desc: 'Haarlinien statt Kisten, viel Weissraum.', sw: ['#f6f5f2', '#ffffff', '#8d9187', '#dcdad3', '#3c3f3a'], group: GROUP_DESIGNS },
  { id: '04-neobrutalism', name: 'Neo-Brutalismus', file: '04-neobrutalism', desc: '3 Pixel schwarz, harte Schlagschatten, laut.', sw: ['#fdf6e3', '#000000', '#ff4d00', '#0047ff', '#ffe600'], group: GROUP_DESIGNS },
  { id: '05-editorial', name: 'Editorial', file: '05-editorial', desc: 'Magazinlayout, Serifenschrift, ein Rot.', sw: ['#f7f3ea', '#1a1713', '#a8232b', '#d9d0bd', '#6b6252'], group: GROUP_DESIGNS },
  { id: '06-neonglass', name: 'Neon-Glas', file: '06-neonglass', desc: 'Glasflaechen, Verlaufskanten, Neonlicht.', sw: ['#07070f', '#14162a', '#22d3ee', '#a855f7', '#f472b6'], group: GROUP_DESIGNS },
  { id: '07-blueprint', name: 'Blueprint', file: '07-blueprint', desc: 'Konstruktionsplan: Raster, Eckmarken, Cyan.', sw: ['#0a2340', '#123a63', '#7fd4ff', '#ffffff', '#c9e6ff'], group: GROUP_DESIGNS },
  { id: '08-botanical', name: 'Botanisch', file: '08-botanical', desc: 'Creme, Blattgruen, Terrakotta, weiche Formen.', sw: ['#f2efe1', '#2f4f3a', '#b5643c', '#8a9a6b', '#d9cfae'], group: GROUP_DESIGNS },
  { id: '09-retro90s', name: 'Skeuomorph 90er', file: '09-retro90s', desc: 'Erhabene Knoepfe, Navy-Titelleiste, Tahoma.', sw: ['#c0c0c0', '#000080', '#ffffff', '#008080', '#808080'], group: GROUP_DESIGNS },
  { id: '10-swiss', name: 'Swiss / Raster', file: '10-swiss', desc: 'Helvetica, Schwarzweiss, ein Rot, Disziplin.', sw: ['#ffffff', '#000000', '#e30613', '#f2f2f2', '#767676'], group: GROUP_DESIGNS },
  { id: '11-feldnotiz', name: 'Feldnotiz', file: '11-feldnotiz', desc: 'Mix 01+02+07+08, sanft: Botanik traegt.', sw: ['#f4efe0', '#2f4030', '#b5643c', '#4a6f8a', '#d9cfb4'], group: GROUP_DESIGNS },
  { id: '12-herbarium', name: 'Herbarium', file: '12-herbarium', desc: 'Mix 01+02+07+08, ausgewogen und warm.', sw: ['#f0ebdc', '#2f4f3a', '#b0603a', '#4a6f8a', '#1d3b5c'], group: GROUP_DESIGNS },
  { id: '13-feldlabor', name: 'Feldlabor', file: '13-feldlabor', desc: 'Mix 01+02+07+08, krassig: Plan um Papier.', sw: ['#0e2c4c', '#f7f1e2', '#b0603a', '#7fd4ff', '#2f4f3a'], group: GROUP_DESIGNS },
  { id: '14-werkbank', name: 'Werkbank', file: '14-werkbank', desc: 'Mix 01+02+07+08, komplett dunkel und warm.', sw: ['#07120c', '#0e1a12', '#e8a15c', '#8fb98a', '#c96f4a'], group: GROUP_DESIGNS },
  { id: '15-werkstattpapier', name: 'Werkstattpapier', file: '15-werkstattpapier', desc: 'Mix 01+02+07+08, handwerklich und hell.', sw: ['#fff6d9', '#3f5c3a', '#e2574c', '#2a6f97', '#f0d9a8'], group: GROUP_DESIGNS },
  { id: '16-liquidglass', name: 'Liquid Glass', file: '16-liquidglass', desc: 'Apfels Liquid Glass: milchige Glaeser, Lichtkanten, Pastellnebel.', sw: ['#dfe9f7', '#0a84ff', '#bf5af2', '#ffffff', '#101828'], group: GROUP_DESIGNS },
]

/** Roh-Tokens je Theme und Schema. Werte sind 1:1 aus den CSS-Blöcken;
 * bei Duplikaten gilt die letzte Deklaration (CSS-Kaskade). */
export const THEME_VARIABLES: Readonly<Record<string, ThemeVariant>> = {
  'papier': {
    light: {
      '--app-bg': '#f1f5f9',
      '--header-bg': '#1e293b',
      '--header-text': '#ffffff',
      '--toolbar-bg': '#ffffff',
      '--toolbar-border': '#e2e8f0',
      '--sidebar-bg': '#f8fafc',
      '--sidebar-border': '#e2e8f0',
      '--paper-bg': '#ffffff',
      '--paper-grid': '#e2e8f0',
      '--ink': '#0f172a',
      '--muted': '#64748b',
      '--accent': '#3b82f6',
      '--accent-hover': '#2563eb',
      '--danger': '#ef4444',
      '--border': '#cbd5e1',
      '--shadow': '0 4px 12px rgba(15, 23, 42, 0.08)',
      '--shadow-sm': '0 2px 6px rgba(15, 23, 42, 0.06)',
      '--radius': '10px',
      '--radius-sm': '6px',
      '--bg': 'var(--app-bg)',
      '--text': 'var(--ink)',
      '--accent-dark': 'var(--accent-hover)',
      '--accent-muted': 'var(--muted)',
      '--border-light': 'var(--toolbar-border)',
      '--surface': 'rgba(255, 255, 255, 0.9)',
      '--surface-strong': 'rgba(248, 250, 252, 0.95)',
      '--field-bg': '#ffffff',
      '--disabled-bg': '#f1f5f9',
      '--button-bg': 'var(--accent)',
      '--button-text': '#ffffff',
      '--button-inactive-bg': '#f1f5f9',
      '--button-inactive-text': 'var(--muted)',
      '--mini-button-hover-bg': '#e2e8f0',
      '--header-h': '56px',
      '--toolbar-top': '108px',
      '--edge-gap': '0px',
      '--bg-image': 'image-set(url(\'../../altes_Papier.webp\') type(\'image/webp\') 1x, url(\'../../altes_Papier.jpg\') type(\'image/jpeg\') 1x)',
      '--sat': '0px',
      '--sab': '0px',
      '--sal': '0px',
      '--sar': '0px',
    },
    dark: {
      '--app-bg': '#0f172a',
      '--header-bg': '#0f172a',
      '--header-text': '#f8fafc',
      '--toolbar-bg': '#1e293b',
      '--toolbar-border': '#334155',
      '--sidebar-bg': '#1e293b',
      '--sidebar-border': '#334155',
      '--paper-bg': '#ffffff',
      '--paper-grid': '#334155',
      '--ink': '#f8fafc',
      '--muted': '#94a3b8',
      '--accent': '#60a5fa',
      '--accent-hover': '#3b82f6',
      '--danger': '#f87171',
      '--border': '#334155',
      '--shadow': '0 4px 12px rgba(0, 0, 0, 0.4)',
      '--shadow-sm': '0 2px 6px rgba(0, 0, 0, 0.3)',
      '--button-inactive-bg': '#334155',
      '--field-bg': '#1e293b',
      '--disabled-bg': '#334155',
      '--surface': 'rgba(30, 41, 59, 0.9)',
      '--surface-strong': 'rgba(30, 41, 59, 0.95)',
      '--text': 'var(--ink)',
    },
  },
  '01-crayon': {
    light: {
      '--font-body': '\'Comic Sans MS\',\'Chalkboard SE\',\'Comic Neue\',cursive',
      '--font-display': '\'Comic Sans MS\',\'Chalkboard SE\',cursive',
      '--bg': '#ffeeba',
      '--bg-2': '#ffd98a',
      '--surface': '#fffdf3',
      '--surface-2': '#fff7e0',
      '--text': '#2f2a26',
      '--text-dim': '#7a6f63',
      '--accent': '#e2574c',
      '--accent-2': '#1f5f80',
      '--accent-contrast': '#fffdf3',
      '--border': '#2f2a26',
      '--border-soft': '#e3d3a8',
      '--field': '#fffdf3',
      '--radius': '20px',
      '--radius-sm': '14px',
      '--shadow': '0 6px 0 #2f2a26',
      '--shadow-sm': '0 3px 0 #2f2a26',
      '--rule': '#cfe4f5',
      '--ink': '#2f2a26',
      '--page': '#fffdf3',
      '--page-edge': '#2f2a26',
      '--tbox-bg': 'rgba(255,247,224,.8)',
      '--tbox-border': '#2f2a26',
      '--ok': '#2f7d4f',
      '--warn': '#c0392b',
    },
    dark: {
      '--font-body': '\'Comic Sans MS\',\'Chalkboard SE\',\'Comic Neue\',cursive',
      '--font-display': '\'Comic Sans MS\',\'Chalkboard SE\',cursive',
      '--bg': '#2b2622',
      '--bg-2': '#3a332d',
      '--surface': '#3d362f',
      '--surface-2': '#4a4239',
      '--text': '#fff6e0',
      '--text-dim': '#c3b39c',
      '--accent': '#ff8a7a',
      '--accent-2': '#7fc4e8',
      '--accent-contrast': '#2f2a26',
      '--border': '#181410',
      '--border-soft': '#5a5048',
      '--field': '#443c34',
      '--radius': '20px',
      '--radius-sm': '14px',
      '--shadow': '0 6px 0 #181410',
      '--shadow-sm': '0 3px 0 #181410',
      '--rule': '#4d6b80',
      '--ink': '#fff6e0',
      '--page': '#4a4239',
      '--page-edge': '#181410',
      '--tbox-bg': 'rgba(255,247,224,.8)',
      '--tbox-border': '#2f2a26',
      '--ok': '#6fd08c',
      '--warn': '#ffb4a8',
    },
  },
  '02-terminal': {
    light: {
      '--font-body': 'ui-monospace,\'SF Mono\',Menlo,Consolas,monospace',
      '--font-display': 'var(--font-body)',
      '--bg': '#eef2ee',
      '--bg-2': '#e2e8e2',
      '--surface': '#fbfdfb',
      '--surface-2': '#f2f6f2',
      '--text': '#0d3a22',
      '--text-dim': '#3f7a58',
      '--accent': '#a86400',
      '--accent-2': '#0d3a22',
      '--accent-contrast': '#eef2ee',
      '--border': '#9fc4ad',
      '--border-soft': '#c6ddce',
      '--field': '#ffffff',
      '--radius': '0px',
      '--radius-sm': '0px',
      '--shadow': 'none',
      '--shadow-sm': '0 0 0 1px rgba(51,255,153,.06)',
      '--rule': 'rgba(13,58,34,.12)',
      '--ink': '#0d3a22',
      '--page': '#ffffff',
      '--page-edge': '#9fc4ad',
      '--tbox-bg': 'rgba(13,58,34,.04)',
      '--tbox-border': '#9fc4ad',
      '--ok': '#0d3a22',
      '--warn': '#a83232',
    },
    dark: {
      '--font-body': 'ui-monospace,\'SF Mono\',Menlo,Consolas,monospace',
      '--font-display': 'var(--font-body)',
      '--bg': '#05080a',
      '--bg-2': '#0a120e',
      '--surface': '#08110d',
      '--surface-2': '#0c1811',
      '--text': '#33ff99',
      '--text-dim': '#1f9e63',
      '--accent': '#ffb000',
      '--accent-2': '#33ff99',
      '--accent-contrast': '#05080a',
      '--border': '#1f5c3d',
      '--border-soft': '#123524',
      '--field': '#0a1a11',
      '--radius': '0px',
      '--radius-sm': '0px',
      '--shadow': 'none',
      '--shadow-sm': '0 0 0 1px rgba(51,255,153,.06)',
      '--rule': 'rgba(51,255,153,.13)',
      '--ink': '#33ff99',
      '--page': '#07130d',
      '--page-edge': '#1f5c3d',
      '--tbox-bg': 'rgba(51,255,153,.05)',
      '--tbox-border': '#1f5c3d',
      '--ok': '#33ff99',
      '--warn': '#ff5f5f',
    },
  },
  '03-zen': {
    light: {
      '--font-body': '\'Helvetica Neue\',Helvetica,Arial,sans-serif',
      '--font-display': 'var(--font-body)',
      '--bg': '#f6f5f2',
      '--bg-2': '#efeeea',
      '--surface': '#ffffff',
      '--surface-2': '#faf9f7',
      '--text': '#3c3f3a',
      '--text-dim': '#8d9187',
      '--accent': '#6f7a6c',
      '--accent-2': '#3c3f3a',
      '--accent-contrast': '#ffffff',
      '--border': '#e6e4de',
      '--border-soft': '#efeeea',
      '--field': '#ffffff',
      '--radius': '26px',
      '--radius-sm': '16px',
      '--shadow': 'none',
      '--shadow-sm': 'none',
      '--rule': '#eae8e2',
      '--ink': '#3c3f3a',
      '--page': '#fffefc',
      '--page-edge': 'rgba(0,0,0,.05)',
      '--tbox-bg': 'rgba(111,122,108,.05)',
      '--tbox-border': '#cfd3ca',
      '--ok': '#6f7a6c',
      '--warn': '#a08a6b',
    },
    dark: {
      '--font-body': '\'Helvetica Neue\',Helvetica,Arial,sans-serif',
      '--font-display': 'var(--font-body)',
      '--bg': '#191a18',
      '--bg-2': '#1f201d',
      '--surface': '#222320',
      '--surface-2': '#282926',
      '--text': '#e6e5df',
      '--text-dim': '#8b8d85',
      '--accent': '#9aa596',
      '--accent-2': '#e6e5df',
      '--accent-contrast': '#191a18',
      '--border': '#2f302c',
      '--border-soft': '#272825',
      '--field': '#1d1e1b',
      '--radius': '26px',
      '--radius-sm': '16px',
      '--shadow': 'none',
      '--shadow-sm': 'none',
      '--rule': '#2c2d29',
      '--ink': '#e6e5df',
      '--page': '#202120',
      '--page-edge': 'rgba(255,255,255,.05)',
      '--tbox-bg': 'rgba(255,255,255,.04)',
      '--tbox-border': '#3a3b36',
      '--ok': '#6f7a6c',
      '--warn': '#a08a6b',
    },
  },
  '04-neobrutalism': {
    light: {
      '--font-body': '\'Helvetica Neue\',Helvetica,Arial,sans-serif',
      '--font-display': 'var(--font-body)',
      '--bg': '#fdf6e3',
      '--bg-2': '#f2ead4',
      '--surface': '#ffffff',
      '--surface-2': '#fdf6e3',
      '--text': '#000000',
      '--text-dim': '#5c5747',
      '--accent': '#ff4d00',
      '--accent-2': '#0047ff',
      '--accent-contrast': '#000000',
      '--border': '#000000',
      '--border-soft': '#000000',
      '--field': '#ffffff',
      '--radius': '0px',
      '--radius-sm': '0px',
      '--shadow': '8px 8px 0 #000000',
      '--shadow-sm': '4px 4px 0 #000000',
      '--rule': '#b9d8f5',
      '--ink': '#000000',
      '--page': '#ffffff',
      '--page-edge': '#000000',
      '--tbox-bg': '#ffe600',
      '--tbox-border': '#000000',
      '--ok': '#00a34a',
      '--warn': '#ff4d00',
    },
    dark: {
      '--font-body': '\'Helvetica Neue\',Helvetica,Arial,sans-serif',
      '--font-display': 'var(--font-body)',
      '--bg': '#111111',
      '--bg-2': '#1c1c1c',
      '--surface': '#1c1c1c',
      '--surface-2': '#262626',
      '--text': '#fdf6e3',
      '--text-dim': '#a8a292',
      '--accent': '#ff4d00',
      '--accent-2': '#5f8dff',
      '--accent-contrast': '#000000',
      '--border': '#fdf6e3',
      '--border-soft': '#fdf6e3',
      '--field': '#262626',
      '--radius': '0px',
      '--radius-sm': '0px',
      '--shadow': '8px 8px 0 #fdf6e3',
      '--shadow-sm': '4px 4px 0 #fdf6e3',
      '--rule': '#2f4d78',
      '--ink': '#fdf6e3',
      '--page': '#1c1c1c',
      '--page-edge': '#fdf6e3',
      '--tbox-bg': '#ffe600',
      '--tbox-border': '#fdf6e3',
      '--ok': '#00a34a',
      '--warn': '#ff4d00',
    },
  },
  '05-editorial': {
    light: {
      '--font-body': 'Georgia,\'Times New Roman\',Times,serif',
      '--font-display': 'Georgia,\'Times New Roman\',Times,serif',
      '--bg': '#f7f3ea',
      '--bg-2': '#efe9db',
      '--surface': '#fbf8f1',
      '--surface-2': '#f4efe2',
      '--text': '#1a1713',
      '--text-dim': '#6b6252',
      '--accent': '#a8232b',
      '--accent-2': '#1a1713',
      '--accent-contrast': '#fbf8f1',
      '--border': '#d9d0bd',
      '--border-soft': '#e4dccb',
      '--field': '#fffdf8',
      '--radius': '0px',
      '--radius-sm': '0px',
      '--shadow': 'none',
      '--shadow-sm': 'none',
      '--rule': '#cdd9e8',
      '--ink': '#1a1713',
      '--page': '#fffefb',
      '--page-edge': 'rgba(26,23,19,.16)',
      '--tbox-bg': 'rgba(168,35,43,.05)',
      '--tbox-border': '#a8232b',
      '--ok': '#4a6b3a',
      '--warn': '#a8232b',
    },
    dark: {
      '--font-body': 'Georgia,\'Times New Roman\',Times,serif',
      '--font-display': 'Georgia,\'Times New Roman\',Times,serif',
      '--bg': '#14120f',
      '--bg-2': '#1c1a16',
      '--surface': '#1a1815',
      '--surface-2': '#22201b',
      '--text': '#ece6d9',
      '--text-dim': '#9a9184',
      '--accent': '#e05a5a',
      '--accent-2': '#ece6d9',
      '--accent-contrast': '#14120f',
      '--border': '#3a352d',
      '--border-soft': '#2b2822',
      '--field': '#201d19',
      '--radius': '0px',
      '--radius-sm': '0px',
      '--shadow': 'none',
      '--shadow-sm': 'none',
      '--rule': '#2f3b4a',
      '--ink': '#ece6d9',
      '--page': '#201d19',
      '--page-edge': 'rgba(236,230,217,.18)',
      '--tbox-bg': 'rgba(224,90,90,.07)',
      '--tbox-border': '#e05a5a',
      '--ok': '#8fbf72',
      '--warn': '#e05a5a',
    },
  },
  '06-neonglass': {
    light: {
      '--font-body': '\'Inter\',\'Segoe UI\',system-ui,sans-serif',
      '--font-display': 'var(--font-body)',
      '--bg': '#eef1fb',
      '--bg-2': '#e2e7f8',
      '--surface': 'rgba(255,255,255,.72)',
      '--surface-2': 'rgba(255,255,255,.55)',
      '--text': '#14162a',
      '--text-dim': '#5a6080',
      '--accent': '#0891b2',
      '--accent-2': '#7c3aed',
      '--accent-contrast': '#ffffff',
      '--border': 'rgba(20,22,42,.12)',
      '--border-soft': 'rgba(20,22,42,.08)',
      '--field': 'rgba(255,255,255,.8)',
      '--radius': '22px',
      '--radius-sm': '14px',
      '--shadow': '0 20px 50px rgba(40,50,120,.14)',
      '--shadow-sm': '0 8px 20px rgba(40,50,120,.10)',
      '--rule': 'rgba(8,145,178,.2)',
      '--ink': '#14162a',
      '--page': 'rgba(255,255,255,.85)',
      '--page-edge': 'rgba(20,22,42,.12)',
      '--tbox-bg': 'rgba(124,58,237,.08)',
      '--tbox-border': 'rgba(124,58,237,.45)',
      '--ok': '#15803d',
      '--warn': '#b45309',
    },
    dark: {
      '--font-body': '\'Inter\',\'Segoe UI\',system-ui,sans-serif',
      '--font-display': 'var(--font-body)',
      '--bg': '#07070f',
      '--bg-2': '#0d0d1c',
      '--surface': 'rgba(22,23,42,.55)',
      '--surface-2': 'rgba(31,32,56,.55)',
      '--text': '#e9eaf6',
      '--text-dim': '#9096b8',
      '--accent': '#22d3ee',
      '--accent-2': '#a855f7',
      '--accent-contrast': '#07070f',
      '--border': 'rgba(255,255,255,.12)',
      '--border-soft': 'rgba(255,255,255,.08)',
      '--field': 'rgba(10,11,24,.6)',
      '--radius': '22px',
      '--radius-sm': '14px',
      '--shadow': '0 20px 60px rgba(0,0,0,.55)',
      '--shadow-sm': '0 8px 24px rgba(0,0,0,.4)',
      '--rule': 'rgba(34,211,238,.16)',
      '--ink': '#e9eaf6',
      '--page': 'rgba(18,19,36,.75)',
      '--page-edge': 'rgba(255,255,255,.14)',
      '--tbox-bg': 'rgba(168,85,247,.12)',
      '--tbox-border': 'rgba(168,85,247,.55)',
      '--ok': '#4ade80',
      '--warn': '#fbbf24',
    },
  },
  '07-blueprint': {
    light: {
      '--font-body': 'ui-monospace,\'SF Mono\',Menlo,Consolas,monospace',
      '--font-display': 'var(--font-body)',
      '--bg': '#eaf4ff',
      '--bg-2': '#dcebfd',
      '--surface': '#f4f9ff',
      '--surface-2': '#e6f1fd',
      '--text': '#0a2340',
      '--text-dim': '#4a7ba6',
      '--accent': '#1668b0',
      '--accent-2': '#0a2340',
      '--accent-contrast': '#f4f9ff',
      '--border': '#9dc4e8',
      '--border-soft': '#c2dbf3',
      '--field': '#ffffff',
      '--radius': '2px',
      '--radius-sm': '1px',
      '--shadow': '0 0 0 1px rgba(127,212,255,.14)',
      '--shadow-sm': 'none',
      '--rule': 'rgba(10,35,64,.18)',
      '--ink': '#0a2340',
      '--page': '#ffffff',
      '--page-edge': '#9dc4e8',
      '--tbox-bg': 'rgba(22,104,176,.06)',
      '--tbox-border': '#7fb0da',
      '--ok': '#1d7a52',
      '--warn': '#a35b00',
    },
    dark: {
      '--font-body': 'ui-monospace,\'SF Mono\',Menlo,Consolas,monospace',
      '--font-display': 'var(--font-body)',
      '--bg': '#0a2340',
      '--bg-2': '#0d2c50',
      '--surface': '#0e2a4c',
      '--surface-2': '#123a63',
      '--text': '#e4f1ff',
      '--text-dim': '#7fa8ce',
      '--accent': '#7fd4ff',
      '--accent-2': '#ffffff',
      '--accent-contrast': '#04182e',
      '--border': '#2a5f96',
      '--border-soft': '#1c4472',
      '--field': '#0b2748',
      '--radius': '2px',
      '--radius-sm': '1px',
      '--shadow': '0 0 0 1px rgba(127,212,255,.14)',
      '--shadow-sm': 'none',
      '--rule': 'rgba(127,212,255,.22)',
      '--ink': '#cfe9ff',
      '--page': '#0b2748',
      '--page-edge': '#2a5f96',
      '--tbox-bg': 'rgba(127,212,255,.08)',
      '--tbox-border': '#4a90d9',
      '--ok': '#6fe3b0',
      '--warn': '#ffd166',
    },
  },
  '08-botanical': {
    light: {
      '--font-body': '\'Palatino Linotype\',\'Book Antiqua\',Palatino,Georgia,serif',
      '--font-display': 'var(--font-body)',
      '--bg': '#f2efe1',
      '--bg-2': '#e8e3cf',
      '--surface': '#fbf8ec',
      '--surface-2': '#f5f1e0',
      '--text': '#2b3226',
      '--text-dim': '#6f7663',
      '--accent': '#5d7a4e',
      '--accent-2': '#2f4f3a',
      '--accent-contrast': '#fbf8ec',
      '--border': '#cbc4a5',
      '--border-soft': '#ddd7bd',
      '--field': '#fffdf4',
      '--radius': '30px 18px 28px 16px',
      '--radius-sm': '20px 12px 18px 10px',
      '--shadow': '0 12px 34px rgba(60,72,48,.16)',
      '--shadow-sm': '0 4px 14px rgba(60,72,48,.10)',
      '--rule': '#d6dcc4',
      '--ink': '#2f4f3a',
      '--page': '#fffef7',
      '--page-edge': '#cbc4a5',
      '--tbox-bg': 'rgba(181,100,60,.08)',
      '--tbox-border': '#b5643c',
      '--ok': '#5d7a4e',
      '--warn': '#b5643c',
    },
    dark: {
      '--font-body': '\'Palatino Linotype\',\'Book Antiqua\',Palatino,Georgia,serif',
      '--font-display': 'var(--font-body)',
      '--bg': '#1e241c',
      '--bg-2': '#262e22',
      '--surface': '#252d22',
      '--surface-2': '#2d3628',
      '--text': '#ecebd8',
      '--text-dim': '#a3ac92',
      '--accent': '#9cbd86',
      '--accent-2': '#dfe9cd',
      '--accent-contrast': '#1e241c',
      '--border': '#46513a',
      '--border-soft': '#39422f',
      '--field': '#2a3225',
      '--radius': '30px 18px 28px 16px',
      '--radius-sm': '20px 12px 18px 10px',
      '--shadow': '0 12px 34px rgba(0,0,0,.5)',
      '--shadow-sm': '0 4px 14px rgba(0,0,0,.35)',
      '--rule': '#3c4733',
      '--ink': '#dfe9cd',
      '--page': '#2b3325',
      '--page-edge': '#46513a',
      '--tbox-bg': 'rgba(181,100,60,.14)',
      '--tbox-border': '#c97a4e',
      '--ok': '#5d7a4e',
      '--warn': '#b5643c',
    },
  },
  '09-retro90s': {
    light: {
      '--font-body': 'Tahoma,\'MS Sans Serif\',\'Segoe UI\',Geneva,sans-serif',
      '--font-display': 'var(--font-body)',
      '--bg': '#008080',
      '--bg-2': '#0a7a7a',
      '--surface': '#c0c0c0',
      '--surface-2': '#d4d0c8',
      '--text': '#000000',
      '--text-dim': '#3b3b3b',
      '--accent': '#000080',
      '--accent-2': '#1084d0',
      '--accent-contrast': '#ffffff',
      '--border': '#808080',
      '--border-soft': '#a0a0a0',
      '--field': '#ffffff',
      '--radius': '0px',
      '--radius-sm': '0px',
      '--shadow': '3px 3px 0 rgba(0,0,0,.32)',
      '--shadow-sm': '1px 1px 0 rgba(0,0,0,.28)',
      '--rule': '#c8dcf0',
      '--ink': '#000000',
      '--page': '#ffffff',
      '--page-edge': '#808080',
      '--tbox-bg': 'rgba(255,255,255,.7)',
      '--tbox-border': '#1084d0',
      '--ok': '#008000',
      '--warn': '#b02020',
    },
    dark: {
      '--font-body': 'Tahoma,\'MS Sans Serif\',\'Segoe UI\',Geneva,sans-serif',
      '--font-display': 'var(--font-body)',
      '--bg': '#3a6ea5',
      '--bg-2': '#2c5c8c',
      '--surface': '#4a4a4a',
      '--surface-2': '#565656',
      '--text': '#f2f2f2',
      '--text-dim': '#c4c4c4',
      '--accent': '#c9d7ff',
      '--accent-2': '#5aa9e6',
      '--accent-contrast': '#1a1a1a',
      '--border': '#2b2b2b',
      '--border-soft': '#3d3d3d',
      '--field': '#3f3f3f',
      '--radius': '0px',
      '--radius-sm': '0px',
      '--shadow': '3px 3px 0 rgba(0,0,0,.32)',
      '--shadow-sm': '1px 1px 0 rgba(0,0,0,.28)',
      '--rule': '#5f7ea8',
      '--ink': '#ffffff',
      '--page': '#f6f6f6',
      '--page-edge': '#2b2b2b',
      '--tbox-bg': 'rgba(255,255,255,.9)',
      '--tbox-border': '#1084d0',
      '--ok': '#008000',
      '--warn': '#b02020',
    },
  },
  '10-swiss': {
    light: {
      '--font-body': '\'Helvetica Neue\',Helvetica,Arial,\'Inter\',sans-serif',
      '--font-display': '\'Helvetica Neue\',Helvetica,Arial,sans-serif',
      '--bg': '#ffffff',
      '--bg-2': '#f2f2f2',
      '--surface': '#ffffff',
      '--surface-2': '#f2f2f2',
      '--text': '#000000',
      '--text-dim': '#767676',
      '--accent': '#e30613',
      '--accent-2': '#000000',
      '--accent-contrast': '#ffffff',
      '--border': '#000000',
      '--border-soft': '#d8d8d8',
      '--field': '#ffffff',
      '--radius': '0px',
      '--radius-sm': '0px',
      '--shadow': 'none',
      '--shadow-sm': 'none',
      '--rule': '#d0d0d0',
      '--ink': '#000000',
      '--page': '#ffffff',
      '--page-edge': '#000000',
      '--tbox-bg': 'rgba(227,6,19,.06)',
      '--tbox-border': '#e30613',
      '--ok': '#000000',
      '--warn': '#e30613',
    },
    dark: {
      '--font-body': '\'Helvetica Neue\',Helvetica,Arial,\'Inter\',sans-serif',
      '--font-display': '\'Helvetica Neue\',Helvetica,Arial,sans-serif',
      '--bg': '#000000',
      '--bg-2': '#0d0d0d',
      '--surface': '#000000',
      '--surface-2': '#141414',
      '--text': '#ffffff',
      '--text-dim': '#8a8a8a',
      '--accent': '#ff2b34',
      '--accent-2': '#ffffff',
      '--accent-contrast': '#000000',
      '--border': '#ffffff',
      '--border-soft': '#3a3a3a',
      '--field': '#0d0d0d',
      '--radius': '0px',
      '--radius-sm': '0px',
      '--shadow': 'none',
      '--shadow-sm': 'none',
      '--rule': '#3a3a3a',
      '--ink': '#ffffff',
      '--page': '#000000',
      '--page-edge': '#ffffff',
      '--tbox-bg': 'rgba(255,43,52,.1)',
      '--tbox-border': '#ff2b34',
      '--ok': '#000000',
      '--warn': '#e30613',
    },
  },
  '11-feldnotiz': {
    light: {
      '--font-body': '\'Palatino Linotype\',\'Book Antiqua\',Palatino,Georgia,serif',
      '--font-display': 'var(--font-body)',
      '--bg': '#f4efe0',
      '--bg-2': '#e9e3cf',
      '--surface': '#fbf7ea',
      '--surface-2': '#f6f0dd',
      '--text': '#2f4030',
      '--text-dim': '#77806d',
      '--accent': '#b5643c',
      '--accent-2': '#2f4030',
      '--accent-contrast': '#fbf7ea',
      '--border': '#c9bfa0',
      '--border-soft': '#ded6bb',
      '--field': '#fffdf3',
      '--radius': '22px 14px 20px 12px',
      '--radius-sm': '15px 10px 14px 9px',
      '--shadow': '0 8px 22px rgba(70,80,55,.14)',
      '--shadow-sm': '0 3px 10px rgba(70,80,55,.09)',
      '--rule': '#dbe1cd',
      '--ink': '#2f4030',
      '--page': '#fffdf3',
      '--page-edge': '#c9bfa0',
      '--tbox-bg': 'rgba(181,100,60,.07)',
      '--tbox-border': '#b5643c',
      '--ok': '#5d7a4e',
      '--warn': '#b5643c',
    },
    dark: {
      '--font-body': '\'Palatino Linotype\',\'Book Antiqua\',Palatino,Georgia,serif',
      '--font-display': 'var(--font-body)',
      '--bg': '#232a20',
      '--bg-2': '#2c3428',
      '--surface': '#2b3327',
      '--surface-2': '#333c2d',
      '--text': '#eceadb',
      '--text-dim': '#9aa38c',
      '--accent': '#d08a5f',
      '--accent-2': '#dfe8cd',
      '--accent-contrast': '#232a20',
      '--border': '#4c5741',
      '--border-soft': '#3c4633',
      '--field': '#2f382b',
      '--radius': '22px 14px 20px 12px',
      '--radius-sm': '15px 10px 14px 9px',
      '--shadow': '0 8px 22px rgba(0,0,0,.45)',
      '--shadow-sm': '0 3px 10px rgba(0,0,0,.3)',
      '--rule': '#3d4733',
      '--ink': '#dfe8cd',
      '--page': '#2e3628',
      '--page-edge': '#4c5741',
      '--tbox-bg': 'rgba(181,100,60,.07)',
      '--tbox-border': '#b5643c',
      '--ok': '#5d7a4e',
      '--warn': '#b5643c',
    },
  },
  '12-herbarium': {
    light: {
      '--font-body': 'ui-monospace,\'SF Mono\',Menlo,Consolas,monospace',
      '--font-display': 'ui-monospace,\'SF Mono\',Menlo,monospace',
      '--font-read': '\'Palatino Linotype\',\'Book Antiqua\',Palatino,Georgia,serif',
      '--bg': '#f0ebdc',
      '--bg-2': '#e5dfca',
      '--surface': '#f9f5e8',
      '--surface-2': '#f2ecda',
      '--text': '#26301f',
      '--text-dim': '#6f7a63',
      '--accent': '#b0603a',
      '--accent-2': '#2f4f3a',
      '--accent-contrast': '#f9f5e8',
      '--border': '#4a5c40',
      '--border-soft': '#d6cfb4',
      '--field': '#fffdf4',
      '--radius': '5px',
      '--radius-sm': '3px',
      '--shadow': '0 6px 18px rgba(60,70,45,.16)',
      '--shadow-sm': '2px 2px 0 rgba(74,92,64,.35)',
      '--rule': '#cfdcc2',
      '--ink': '#2f4f3a',
      '--page': '#fffdf4',
      '--page-edge': '#4a5c40',
      '--tbox-bg': 'rgba(176,96,58,.08)',
      '--tbox-border': '#b0603a',
      '--ok': '#5d7a4e',
      '--warn': '#b0603a',
    },
    dark: {
      '--font-body': 'ui-monospace,\'SF Mono\',Menlo,Consolas,monospace',
      '--font-display': 'ui-monospace,\'SF Mono\',Menlo,monospace',
      '--font-read': '\'Palatino Linotype\',\'Book Antiqua\',Palatino,Georgia,serif',
      '--bg': '#1d251c',
      '--bg-2': '#25301f',
      '--surface': '#242d21',
      '--surface-2': '#2c3726',
      '--text': '#eae9d8',
      '--text-dim': '#98a18b',
      '--accent': '#d4805a',
      '--accent-2': '#cfe0b8',
      '--accent-contrast': '#1d251c',
      '--border': '#8fa77d',
      '--border-soft': '#3c4733',
      '--field': '#28321f',
      '--radius': '5px',
      '--radius-sm': '3px',
      '--shadow': '0 6px 18px rgba(0,0,0,.5)',
      '--shadow-sm': '2px 2px 0 rgba(143,167,125,.4)',
      '--rule': '#3a452f',
      '--ink': '#dfe8cd',
      '--page': '#2a3323',
      '--page-edge': '#8fa77d',
      '--tbox-bg': 'rgba(176,96,58,.08)',
      '--tbox-border': '#b0603a',
      '--ok': '#5d7a4e',
      '--warn': '#b0603a',
    },
  },
  '13-feldlabor': {
    light: {
      '--font-body': 'ui-monospace,\'SF Mono\',Menlo,Consolas,monospace',
      '--font-display': 'var(--font-body)',
      '--font-read': '\'Palatino Linotype\',\'Book Antiqua\',Palatino,Georgia,serif',
      '--bg': '#0e2c4c',
      '--bg-2': '#123a63',
      '--surface': '#123a63',
      '--surface-2': '#16457a',
      '--text': '#e6f2ff',
      '--text-dim': '#8fb8dd',
      '--accent': '#ffb98a',
      '--accent-2': '#7fd4ff',
      '--accent-contrast': '#08192c',
      '--border': '#7fd4ff',
      '--border-soft': '#2a5f96',
      '--field': '#0b2748',
      '--radius': '0px',
      '--radius-sm': '0px',
      '--shadow': '4px 4px 0 #06121f',
      '--shadow-sm': '2px 2px 0 rgba(127,212,255,.3)',
      '--rule': 'rgba(127,212,255,.2)',
      '--ink': '#2f4f3a',
      '--page': '#f7f1e2',
      '--page-edge': '#08192c',
      '--tbox-bg': 'rgba(176,96,58,.1)',
      '--tbox-border': '#b0603a',
      '--ok': '#8ee6b8',
      '--warn': '#ffb98a',
    },
    dark: {
      '--font-body': 'ui-monospace,\'SF Mono\',Menlo,Consolas,monospace',
      '--font-display': 'var(--font-body)',
      '--font-read': '\'Palatino Linotype\',\'Book Antiqua\',Palatino,Georgia,serif',
      '--bg': '#071829',
      '--bg-2': '#0b2138',
      '--surface': '#0c2740',
      '--surface-2': '#103050',
      '--text': '#dceeff',
      '--text-dim': '#79a3ca',
      '--accent': '#ffb98a',
      '--accent-2': '#a8e2ff',
      '--accent-contrast': '#06121f',
      '--border': '#a8e2ff',
      '--border-soft': '#1d4a76',
      '--field': '#082034',
      '--radius': '0px',
      '--radius-sm': '0px',
      '--shadow': '4px 4px 0 #01080f',
      '--shadow-sm': '2px 2px 0 rgba(127,212,255,.3)',
      '--rule': 'rgba(127,212,255,.2)',
      '--ink': '#2f4f3a',
      '--page': '#efe7d4',
      '--page-edge': '#01080f',
      '--tbox-bg': 'rgba(176,96,58,.1)',
      '--tbox-border': '#b0603a',
      '--ok': '#8ee6b8',
      '--warn': '#ffb98a',
    },
  },
  '14-werkbank': {
    light: {
      '--font-body': 'ui-monospace,\'SF Mono\',Menlo,Consolas,monospace',
      '--font-display': 'var(--font-body)',
      '--font-read': '\'Palatino Linotype\',\'Book Antiqua\',Palatino,Georgia,serif',
      '--bg': '#f2efe2',
      '--bg-2': '#e8e4d2',
      '--surface': '#fbf9ef',
      '--surface-2': '#f5f2e5',
      '--text': '#22301f',
      '--text-dim': '#6c7a63',
      '--accent': '#b5651f',
      '--accent-2': '#8c4a2c',
      '--accent-contrast': '#fbf9ef',
      '--border': '#b9c4a8',
      '--border-soft': '#d5dcc7',
      '--field': '#ffffff',
      '--radius': '4px',
      '--radius-sm': '2px',
      '--shadow': 'none',
      '--shadow-sm': '0 0 0 1px rgba(232,161,92,.12)',
      '--rule': 'rgba(34,48,31,.14)',
      '--ink': '#2f4f3a',
      '--page': '#fffdf3',
      '--page-edge': '#b9c4a8',
      '--tbox-bg': 'rgba(181,101,31,.07)',
      '--tbox-border': '#b5651f',
      '--ok': '#4a7a3f',
      '--warn': '#b5651f',
    },
    dark: {
      '--font-body': 'ui-monospace,\'SF Mono\',Menlo,Consolas,monospace',
      '--font-display': 'var(--font-body)',
      '--font-read': '\'Palatino Linotype\',\'Book Antiqua\',Palatino,Georgia,serif',
      '--bg': '#07120c',
      '--bg-2': '#0c1a12',
      '--surface': '#0d1c13',
      '--surface-2': '#11251a',
      '--text': '#dcefe0',
      '--text-dim': '#7fa68a',
      '--accent': '#e8a15c',
      '--accent-2': '#c96f4a',
      '--accent-contrast': '#07120c',
      '--border': '#33563f',
      '--border-soft': '#1e3a29',
      '--field': '#0a1a11',
      '--radius': '4px',
      '--radius-sm': '2px',
      '--shadow': 'none',
      '--shadow-sm': '0 0 0 1px rgba(232,161,92,.12)',
      '--rule': 'rgba(143,185,138,.16)',
      '--ink': '#8fb98a',
      '--page': '#0b1c12',
      '--page-edge': '#33563f',
      '--tbox-bg': 'rgba(232,161,92,.07)',
      '--tbox-border': '#e8a15c',
      '--ok': '#9fd48f',
      '--warn': '#e8a15c',
    },
  },
  '15-werkstattpapier': {
    light: {
      '--font-body': '\'Comic Sans MS\',\'Chalkboard SE\',cursive',
      '--font-display': '\'Comic Sans MS\',\'Chalkboard SE\',cursive',
      '--font-mono': 'ui-monospace,\'SF Mono\',Menlo,Consolas,monospace',
      '--bg': '#fff6d9',
      '--bg-2': '#f6e6bc',
      '--surface': '#fffdf0',
      '--surface-2': '#fbf3d8',
      '--text': '#33301f',
      '--text-dim': '#7d7359',
      '--accent': '#e2574c',
      '--accent-2': '#3f5c3a',
      '--accent-contrast': '#fffdf0',
      '--border': '#33301f',
      '--border-soft': '#e0d5ae',
      '--field': '#fffdf0',
      '--radius': '18px',
      '--radius-sm': '13px',
      '--shadow': '0 5px 0 #33301f',
      '--shadow-sm': '0 3px 0 #33301f',
      '--rule': '#cfe3d6',
      '--ink': '#3f5c3a',
      '--page': '#fffdf0',
      '--page-edge': '#33301f',
      '--tbox-bg': 'rgba(226,87,76,.09)',
      '--tbox-border': '#e2574c',
      '--ok': '#3f7d4a',
      '--warn': '#e2574c',
    },
    dark: {
      '--font-body': '\'Comic Sans MS\',\'Chalkboard SE\',cursive',
      '--font-display': '\'Comic Sans MS\',\'Chalkboard SE\',cursive',
      '--font-mono': 'ui-monospace,\'SF Mono\',Menlo,Consolas,monospace',
      '--bg': '#2a2a1f',
      '--bg-2': '#363525',
      '--surface': '#33331f',
      '--surface-2': '#3e3e26',
      '--text': '#fbf3d8',
      '--text-dim': '#b3a888',
      '--accent': '#ff8f7f',
      '--accent-2': '#9cc48c',
      '--accent-contrast': '#2a2a1f',
      '--border': '#14140d',
      '--border-soft': '#4f4f33',
      '--field': '#3a3a22',
      '--radius': '18px',
      '--radius-sm': '13px',
      '--shadow': '0 5px 0 #14140d',
      '--shadow-sm': '0 3px 0 #14140d',
      '--rule': '#4f6b52',
      '--ink': '#c8e2b4',
      '--page': '#3e3e26',
      '--page-edge': '#14140d',
      '--tbox-bg': 'rgba(255,143,127,.12)',
      '--tbox-border': '#ff8f7f',
      '--ok': '#3f7d4a',
      '--warn': '#e2574c',
    },
  },
  '16-liquidglass': {
    light: {
      '--font-body': '\'Inter\',\'Segoe UI\',system-ui,sans-serif',
      '--font-display': 'var(--font-body)',
      '--font-mono': '\'SF Mono\',ui-monospace,\'Cascadia Mono\',Menlo,monospace',
      '--bg': '#e3ebf7',
      '--bg-2': '#d8e2f2',
      '--surface': 'rgba(255,255,255,.45)',
      '--surface-2': 'rgba(255,255,255,.6)',
      '--text': '#101828',
      '--text-dim': '#5a6478',
      '--accent': '#0a84ff',
      '--accent-2': '#bf5af2',
      '--accent-contrast': '#ffffff',
      '--border': 'rgba(255,255,255,.65)',
      '--border-soft': 'rgba(255,255,255,.4)',
      '--field': 'rgba(255,255,255,.5)',
      '--radius': '26px',
      '--radius-sm': '16px',
      '--shadow': '0 24px 60px rgba(40,60,120,.18), 0 2px 8px rgba(40,60,120,.08)',
      '--shadow-sm': '0 10px 30px rgba(40,60,120,.14), 0 1px 4px rgba(40,60,120,.08)',
      '--rule': 'rgba(20,40,90,.18)',
      '--ink': '#101828',
      '--page': 'rgba(255,255,255,.5)',
      '--page-edge': 'rgba(255,255,255,.85)',
      '--tbox-bg': 'rgba(255,255,255,.35)',
      '--tbox-border': 'rgba(10,132,255,.5)',
      '--ok': '#1f9d4d',
      '--warn': '#b45309',
      '--glass-face': 'linear-gradient(135deg, rgba(255,255,255,.92), rgba(255,255,255,.58) 28%, rgba(255,255,255,.72) 85%)',
      '--glass-face-btn': 'linear-gradient(135deg, rgba(255,255,255,.98), rgba(255,255,255,.72) 38%, rgba(255,255,255,.84))',
      '--glass-edge': 'linear-gradient(135deg, rgba(255,255,255,.97), rgba(255,255,255,.4) 28%, rgba(255,255,255,.08) 52%, rgba(255,255,255,.58) 100%)',
      '--glass-hover': 'linear-gradient(135deg, color-mix(in srgb, var(--accent) 22%, rgba(255,255,255,.6)), color-mix(in srgb, var(--accent) 10%, rgba(255,255,255,.4)))',
      '--glass-rim': 'rgba(255,255,255,.92)',
      '--glass-rim-soft': 'rgba(255,255,255,.42)',
      '--glass-blur': 'blur(10px) saturate(1.8)',
      '--glass-glow': 'rgba(10,132,255,.25)',
      '--bg-image': 'radial-gradient(at 8% 10%, rgba(10,132,255,.22) 0px, transparent 55%), radial-gradient(at 92% 6%, rgba(191,90,242,.2) 0px, transparent 50%), radial-gradient(at 78% 88%, rgba(100,210,255,.2) 0px, transparent 55%), radial-gradient(at 12% 88%, rgba(255,178,120,.18) 0px, transparent 45%), radial-gradient(at 50% 45%, rgba(255,255,255,.4) 0px, transparent 60%), linear-gradient(180deg, #e9f0fb, #d9e3f4)',
    },
    dark: {
      '--font-body': '\'Inter\',\'Segoe UI\',system-ui,sans-serif',
      '--font-display': 'var(--font-body)',
      '--font-mono': '\'SF Mono\',ui-monospace,\'Cascadia Mono\',Menlo,monospace',
      '--bg': '#0b1020',
      '--bg-2': '#0e1428',
      '--surface': 'rgba(28,38,68,.45)',
      '--surface-2': 'rgba(42,52,88,.55)',
      '--text': '#eef2ff',
      '--text-dim': '#9aa4c4',
      '--accent': '#0a84ff',
      '--accent-2': '#bf5af2',
      '--accent-contrast': '#ffffff',
      '--border': 'rgba(255,255,255,.18)',
      '--border-soft': 'rgba(255,255,255,.1)',
      '--field': 'rgba(18,26,50,.5)',
      '--radius': '26px',
      '--radius-sm': '16px',
      '--shadow': '0 24px 60px rgba(0,0,0,.5), 0 2px 10px rgba(0,0,0,.35)',
      '--shadow-sm': '0 10px 30px rgba(0,0,0,.4), 0 1px 4px rgba(0,0,0,.3)',
      '--rule': 'rgba(140,170,255,.2)',
      '--ink': '#eef2ff',
      '--page': 'rgba(18,26,54,.48)',
      '--page-edge': 'rgba(255,255,255,.2)',
      '--tbox-bg': 'rgba(191,90,242,.08)',
      '--tbox-border': 'rgba(10,132,255,.55)',
      '--ok': '#30d158',
      '--warn': '#ffd60a',
      '--glass-face': 'linear-gradient(135deg, rgba(255,255,255,.34), rgba(255,255,255,.22) 28%, rgba(255,255,255,.26) 85%)',
      '--glass-face-btn': 'linear-gradient(135deg, rgba(255,255,255,.4), rgba(255,255,255,.3) 38%, rgba(255,255,255,.34))',
      '--glass-edge': 'linear-gradient(135deg, rgba(255,255,255,.46), rgba(255,255,255,.2) 28%, rgba(255,255,255,.04) 52%, rgba(255,255,255,.28) 100%)',
      '--glass-hover': 'linear-gradient(135deg, color-mix(in srgb, var(--accent) 30%, rgba(255,255,255,.14)), color-mix(in srgb, var(--accent) 16%, rgba(255,255,255,.07)))',
      '--glass-rim': 'rgba(255,255,255,.42)',
      '--glass-rim-soft': 'rgba(255,255,255,.18)',
      '--glass-blur': 'blur(10px) saturate(2)',
      '--glass-glow': 'rgba(10,132,255,.35)',
      '--bg-image': 'radial-gradient(at 10% 8%, rgba(10,132,255,.32) 0px, transparent 55%), radial-gradient(at 90% 10%, rgba(191,90,242,.26) 0px, transparent 50%), radial-gradient(at 72% 90%, rgba(64,200,255,.2) 0px, transparent 55%), radial-gradient(at 18% 92%, rgba(255,120,170,.16) 0px, transparent 45%), linear-gradient(180deg, #0d1226, #080c1a)',
    },
  },
}

/** `_shared.css` mappt Design-Tokens auf die Namen, die styles.css erwartet.
 * Nur für Nicht-Papier-Themes aktiv. */
export const ADAPTER_SELECTOR = ':root[data-theme]:not([data-theme="papier"])'

export const ADAPTER_VARIABLES: Readonly<ThemeVariables> = {
  '--accent-dark': 'var(--accent-2)',
  '--accent-muted': 'var(--text-dim)',
  '--border-light': 'var(--border-soft)',
  '--surface-strong': 'var(--surface-2)',
  '--field-bg': 'var(--field)',
  '--disabled-bg': 'var(--surface-2)',
  '--button-bg': 'var(--accent)',
  '--button-text': 'var(--accent-contrast)',
  '--button-inactive-bg': 'var(--surface-2)',
  '--button-inactive-text': 'var(--text-dim)',
  '--mini-button-hover-bg': 'var(--surface-2)',
  '--bg-image': 'linear-gradient(var(--bg), var(--bg))',
  '--paper-texture': 'linear-gradient(transparent, transparent)',
}

/** Altformen: `apply('')` bedeutete in js/themes.js schon immer Standard. */
export const LEGACY_MAP: Readonly<Record<string, string>> = {
  '': DEFAULT_ID,
}

/** Param-Schreibweisen aus `?scheme=` (js/themes.js#paramScheme). */
export const LEGACY_SCHEME_MAP: Readonly<Record<string, SchemeChoice>> = {
  hell: 'light',
  light: 'light',
  dunkel: 'dark',
  dark: 'dark',
  auto: 'auto',
  system: 'auto',
}

/** Kern-Tokens, die jedes Design in beiden Schemata setzt. */
export const DESIGN_TOKENS: readonly string[] = [
  '--font-body',
  '--font-display',
  '--bg',
  '--bg-2',
  '--surface',
  '--surface-2',
  '--text',
  '--text-dim',
  '--accent',
  '--accent-2',
  '--accent-contrast',
  '--border',
  '--border-soft',
  '--field',
  '--radius',
  '--radius-sm',
  '--shadow',
  '--shadow-sm',
  '--rule',
  '--ink',
  '--page',
  '--page-edge',
  '--tbox-bg',
  '--tbox-border',
  '--ok',
  '--warn',
]

export function byId(id: unknown): Theme | null {
  if (typeof id !== 'string' || !id) return null
  for (const t of THEMES) if (t.id === id) return t
  return null
}

/** Kanonische Theme-ID: Legacy/Leeres/Unbekanntes -> `papier`. */
export function normalizeId(v: unknown): string {
  if (v == null) return DEFAULT_ID
  const s = String(v)
  if (Object.prototype.hasOwnProperty.call(LEGACY_MAP, s)) return LEGACY_MAP[s]
  return byId(s) ? s : DEFAULT_ID
}

/** Theme auflösen (fällt nie auf null – immer renderbar). */
export function resolve(v: unknown): Theme {
  return byId(normalizeId(v)) || byId(DEFAULT_ID)!
}

export function list(): Theme[] {
  return THEMES.slice()
}

/** Wie `savedTheme()`: nur eine exakt bekannte ID zählt, sonst Standard. */
export function savedTheme(v: unknown): string {
  return typeof v === 'string' && v && byId(v) ? v : DEFAULT_ID
}

/** `?theme=` gewinnt nur, wenn die ID bekannt ist; sonst gespeicherter Wert. */
export function activeTheme(param?: unknown, stored?: unknown): string {
  return typeof param === 'string' && byId(param) ? param : savedTheme(stored)
}

/** Wie `applyScheme`: nur exakt light/dark/auto, sonst auto. */
export function normalizeScheme(v: unknown): SchemeChoice {
  return v === 'light' || v === 'dark' || v === 'auto' ? v : DEFAULT_SCHEME
}

/** Wie `savedScheme()`: gespeichert wird nur light/dark, sonst auto. */
export function savedScheme(v: unknown): SchemeChoice {
  return v === 'light' || v === 'dark' ? v : DEFAULT_SCHEME
}

/** Wie `paramScheme()`: hell/light, dunkel/dark, auto/system; sonst null. */
export function schemeFromParam(v: unknown): SchemeChoice | null {
  if (typeof v !== 'string') return null
  const s = v.toLowerCase()
  return Object.prototype.hasOwnProperty.call(LEGACY_SCHEME_MAP, s) ? LEGACY_SCHEME_MAP[s] : null
}

/** Wie `resolveScheme()`: 'auto'/Unbekanntes wird zu light|dark aufgelöst. */
export function resolveScheme(v: unknown, systemDark = false): EffectiveScheme {
  if (v === 'light' || v === 'dark') return v
  return systemDark ? 'dark' : 'light'
}

/** Wie `activeScheme()`: URL-Parameter schlägt gespeicherte Auswahl. */
export function activeScheme(param?: unknown, stored?: unknown): SchemeChoice {
  return schemeFromParam(param) || savedScheme(stored)
}

export interface CurrentInput {
  theme?: unknown
  scheme?: unknown
  effectiveScheme?: unknown
}

export interface CurrentThemeState {
  id: string
  scheme: SchemeChoice
  effectiveScheme: EffectiveScheme
}

/** DOM-loses Gegenstück zu `current()`. */
export function current(input: CurrentInput = {}): CurrentThemeState {
  const id = typeof input.theme === 'string' && byId(input.theme) ? input.theme : DEFAULT_ID
  return {
    id,
    scheme: normalizeScheme(input.scheme),
    effectiveScheme: input.effectiveScheme === 'dark' ? 'dark' : 'light',
  }
}

export interface ApplyOptions {
  /** Nutzerwahl; wird wie `data-scheme` aufgelöst. */
  scheme?: unknown
  /** Ergebnis von prefers-color-scheme: dark (Default false). */
  systemDark?: boolean
  /** false = nur Vorschau, nichts persistieren. */
  persist?: boolean
  /** App-Basis (Default './'). */
  base?: string
}

export interface ApplyData {
  id: string
  name: string
  theme: Theme
  scheme: SchemeChoice
  effectiveScheme: EffectiveScheme
  attributes: { 'data-theme': string, 'data-scheme': EffectiveScheme }
  stylesheets: string[]
  removeStylesheets: string[]
  linkIds: { shared: string | null, theme: string }
  storage: { key: string, value: string | null } | null
}

export interface SchemeApplyData {
  scheme: SchemeChoice
  effectiveScheme: EffectiveScheme
  attributes: { 'data-scheme': EffectiveScheme }
  storage: { key: string, value: SchemeChoice } | null
}

export function basePath(base?: string): string {
  return base == null || base === '' ? './' : base
}

/** Link-Reihenfolge wie im Dokument: `_shared.css` vor `<thema>.css`;
 * Papier lädt den Adapter nicht. */
export function stylesheetPaths(id: unknown, base?: string): string[] {
  const t = resolve(id)
  const b = basePath(base)
  const out: string[] = []
  if (!t.noAdapter) out.push(b + SHARED)
  out.push(b + THEMES_DIR + t.file + '.css')
  return out
}

/** Adapter-Link, der bei einem Wechsel zu Papier entfernt werden muss. */
export function removedStylesheets(id: unknown): string[] {
  return resolve(id).noAdapter ? [LINK_IDS.shared] : []
}

/** Reine Beschreibung von `applyTheme()` + `applyScheme()` für die App. */
export function applyData(id: unknown, opts: ApplyOptions = {}): ApplyData {
  const t = resolve(id)
  const scheme = normalizeScheme(opts.scheme)
  const effectiveScheme = resolveScheme(opts.scheme == null ? DEFAULT_SCHEME : opts.scheme, opts.systemDark === true)
  const persist = opts.persist !== false
  return {
    id: t.id,
    name: t.name,
    theme: t,
    scheme,
    effectiveScheme,
    attributes: { 'data-theme': t.id, 'data-scheme': effectiveScheme },
    stylesheets: stylesheetPaths(t.id, opts.base),
    removeStylesheets: removedStylesheets(t.id),
    linkIds: { shared: t.noAdapter ? null : LINK_IDS.shared, theme: LINK_IDS.theme },
    storage: persist ? { key: STORE, value: t.id === DEFAULT_ID ? null : t.id } : null,
  }
}

/** Reine Beschreibung von `applyScheme()`. */
export function schemeData(s: unknown, opts: { systemDark?: boolean, persist?: boolean } = {}): SchemeApplyData {
  const scheme = normalizeScheme(s)
  const effectiveScheme = resolveScheme(s, opts.systemDark === true)
  return {
    scheme,
    effectiveScheme,
    attributes: { 'data-scheme': effectiveScheme },
    storage: opts.persist === false ? null : { key: STORE_SCHEME, value: scheme },
  }
}

/** Wie `apply()` in js/themes.js: liefert das aufgelöste Theme. */
export function apply(id: unknown, opts: ApplyOptions = {}): Theme {
  return applyData(id, opts).theme
}

/** Wie `setScheme()`: liefert die aufgelöste Helligkeit als Daten. */
export function setScheme(s: unknown, opts: { systemDark?: boolean, persist?: boolean } = {}): SchemeApplyData {
  return schemeData(s, opts)
}

export interface PreviewOptions {
  systemDark?: boolean
  base?: string
  /** Theme, das bei unbekannter/fehlender ID bleiben soll (wie `current()`). */
  current?: unknown
}

/** Wie `preview()`: erzwingt Theme/Helligkeit ohne zu persistieren. */
export function preview(id?: unknown, scheme: unknown = DEFAULT_SCHEME, opts: PreviewOptions = {}): ApplyData {
  const keep = opts.current !== undefined ? normalizeId(opts.current) : DEFAULT_ID
  const target = id !== undefined && byId(id) ? id : keep
  return applyData(target, { scheme, systemDark: opts.systemDark, persist: false, base: opts.base })
}

/** Effektive Tokens für ein Schema (Dark erbt fehlende Werte aus Light). */
export function tokensFor(id: unknown, scheme: EffectiveScheme = 'light'): ThemeVariables {
  const v = THEME_VARIABLES[resolve(id).id]
  if (!v) return {}
  return scheme === 'dark' ? { ...v.light, ...v.dark } : { ...v.light }
}

export function tokenValue(id: unknown, name: string, scheme: EffectiveScheme = 'light'): string | null {
  const vars = tokensFor(id, scheme)
  return Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : null
}

function declarations(vars: ThemeVariables): string {
  return Object.keys(vars).map((name) => `  ${name}: ${vars[name]};`).join('\n')
}

/** CSS-Regel für genau einen Schema-Block (Rohtokens wie in der Quelle). */
export function cssRule(id: unknown, scheme: EffectiveScheme = 'light'): string {
  const t = resolve(id)
  const vars = THEME_VARIABLES[t.id]
  const sel =
    scheme === 'dark'
      ? `:root[${THEME_ATTRIBUTE}="${t.id}"][${SCHEME_ATTRIBUTE}="dark"]`
      : `:root[${THEME_ATTRIBUTE}="${t.id}"]`
  return `${sel} {\n${declarations(vars ? vars[scheme] : {})}\n}`
}

/** Beide Schema-Blöcke als ein CSS-String (Reihenfolge wie die Quelle). */
export function cssText(id: unknown): string {
  const t = resolve(id)
  return `${cssRule(t.id, 'light')}\n\n${cssRule(t.id, 'dark')}\n`
}

/** Optgroups für Auswahl-Listen: Standard zuerst, dann die Designs. */
export function groups(): ThemeGroup[] {
  const out: ThemeGroup[] = []
  const seen = new Map<string, Theme[]>()
  for (const t of THEMES) {
    const label = t.group || GROUP_DESIGNS
    if (!seen.has(label)) {
      seen.set(label, [])
      out.push({ label, items: seen.get(label)! })
    }
    seen.get(label)!.push(t)
  }
  return out
}

/** Vollständige API (Parität zum reinen Teil von `window.FederwerkThemes`,
 * plus Katalog-/CSS-Helfer für die native App). */
export const FederwerkThemes = {
  STORE,
  STORE_SCHEME,
  SHARED,
  THEMES_DIR,
  DEFAULT_ID,
  DEFAULT_SCHEME,
  THEME_ATTRIBUTE,
  SCHEME_ATTRIBUTE,
  LINK_IDS,
  UI_CLASSES,
  GROUP_STANDARD,
  GROUP_DESIGNS,
  THEME_SCHEMES,
  THEMES,
  THEME_VARIABLES,
  ADAPTER_SELECTOR,
  ADAPTER_VARIABLES,
  LEGACY_MAP,
  LEGACY_SCHEME_MAP,
  DESIGN_TOKENS,
  byId,
  normalizeId,
  resolve,
  list,
  savedTheme,
  activeTheme,
  normalizeScheme,
  savedScheme,
  schemeFromParam,
  resolveScheme,
  activeScheme,
  current,
  basePath,
  stylesheetPaths,
  removedStylesheets,
  applyData,
  schemeData,
  apply,
  setScheme,
  preview,
  tokensFor,
  tokenValue,
  cssRule,
  cssText,
  groups,
}

export default FederwerkThemes
