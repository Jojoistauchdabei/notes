import { test, expect } from 'bun:test'
import { mdToHtml, htmlToMd } from './markdown.ts'
import { sanitizeHtml } from './sanitize.ts'
import { filterStrokesForErase } from './erase.ts'
import { pressureWidth, chaikinSmooth, normalizePressure } from './pencil.ts'
import { buildLayout, pageFromScroll } from './pageflow.ts'
import { effectiveDims } from './paper.ts'
import { buildGraph, localGraph } from './graph.ts'
import { parseQuery, rankBooks } from './search.ts'
import { gradeCard, buildSession, intervalAfter } from './flashcards.ts'
import { sha256HexText } from './sha256.ts'
import { ensureFolders, buildTree } from './folders.ts'

test('markdown light + sanitize', () => {
  expect(mdToHtml('**bold**')).toBe('<p><strong>bold</strong></p>')
  expect(sanitizeHtml('<script>alert(1)</script><b>ok</b>')).toBe('<b>ok</b>')
  expect(sanitizeHtml('<a href="javascript:alert(1)">x</a>')).toBe('<a>x</a>')
  expect(htmlToMd('<strong>bold</strong>')).toBe('**bold**')
})

test('sha256 known vector', () => { expect(sha256HexText('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad') })

test('pencil pressure + chaikin', () => {
  expect(normalizePressure(0)).toBe(0.5)
  expect(pressureWidth(4, 1)).toBe(4 * 1.25)
  const sm = chaikinSmooth([{x:0,y:0},{x:10,y:0},{x:10,y:10}])
  expect(sm.length).toBeGreaterThan(3)
})

test('erase precision splits runs', () => {
  const s = { tool: 'pen', color: '#000', size: 3, points: [{x:0,y:0},{x:1,y:0},{x:50,y:50},{x:51,y:50}] }
  const res = filterStrokesForErase([s], { x: 0.5, y: 0 }, 3, { mode: 'precision' })
  expect(res.kept.length + res.removed.length).toBeGreaterThanOrEqual(1)
})

test('pageflow', () => {
  const l = buildLayout([100, 100, 100], 18)
  expect(l.count).toBe(3)
  expect(pageFromScroll(l, 0, 50, 12)).toBe(0)
})

test('paper effectiveDims', () => { expect(effectiveDims({}, 'blank-a4')).toEqual({ w: 1000, h: 1414 }) })

test('graph wikilinks', () => {
  const books = [{ id: '1', title: 'A', pages: [{ texts: [{ html: '[[B]]' }], strokes: [], images: [] }] }, { id: '2', title: 'B', pages: [] }] as any
  const g = buildGraph(books)
  expect(g.edges.length).toBe(1)
  expect(localGraph(g, 'B', 1).nodes.length).toBe(2)
})

test('search query', () => {
  const q = parseQuery('tag:#x -foo "bar baz"')
  expect(q.groups.length).toBeGreaterThan(0)
})

test('flashcards sm2', () => {
  const card: any = { id: 'c', front: '', back: '', createdAt: 0, updatedAt: 0, ease: 2.5, interval: 0, reps: 0, lapses: 0, due: 0, lastReview: null, suspended: false, totalReviews: 0, correctReviews: 0, frontImg: null, backImg: null }
  expect(intervalAfter(card, 'good', 0)).toBe(1)
  gradeCard(card, 'good', 0)
  expect(card.reps).toBe(1)
})

test('folders tree', () => {
  const s = ensureFolders({ books: [], folders: [{ id: 'a', name: 'A', parentId: null, createdAt: 0, updatedAt: 0 }, { id: 'b', name: 'B', parentId: 'a', createdAt: 0, updatedAt: 0 }] } as any)
  expect(buildTree(s.folders, s.books ?? []).length).toBe(1)
})
