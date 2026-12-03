import { describe, test, expect } from 'bun:test'
import { exportGoodNotes, parseDocument, mapPage, runsToHtml, federwerkMeta, decodeMessage, decodeDelimited, wmsg, wdelimited, strToBytes, makeThumbnail } from './goodnotes.ts'
import { GNZip } from './gnzip.ts'

describe('goodnotes part 4', () => {
  test('protobuf writer roundtrip via decodeMessage', () => {
    const msg = wmsg([[1, 0, 1], [2, 2, strToBytes('hallo')], [3, 5, 1.5]])
    const dec = decodeMessage(msg)
    expect(dec.fields.length).toBe(3)
    const b = wdelimited([msg, msg])
    const recs = decodeDelimited(b)
    expect(recs.length).toBe(2)
  })

  test('exportGoodNotes -> readZip -> parseDocument roundtrip', async () => {
    const book = {
      title: 'Roundtrip',
      pages: [
        {
          id: 'p1',
          strokes: [{ tool: 'pen', color: '#112233', size: 3, points: [{ x: 100, y: 100, p: 0.5 }, { x: 200, y: 150, p: 0.5 }, { x: 300, y: 200, p: 0.5 }] }],
          texts: [{ x: 0.1, y: 0.1, html: '<b>Hallo</b> Welt' }],
          images: [],
          bg: null,
        },
      ],
    }
    const zip = exportGoodNotes(book)
    expect(zip.length).toBeGreaterThan(22)
    const members = await GNZip.readZip(zip)
    expect(members['schema.pb']).toBeTruthy()
    expect(members['index.notes.pb']).toBeTruthy()
    const doc = parseDocument(members, 'fallback')
    expect(doc.pages.length).toBe(1)
    expect(doc.title).toBe('Roundtrip')
    const mapped = mapPage(doc.pages[0] as never)
    expect(mapped.strokes.length).toBeGreaterThanOrEqual(1)
  })

  test('federwerk.json metadata is written', async () => {
    const zip = exportGoodNotes({ title: 'Meta', pages: [{ strokes: [], texts: [], images: [], bg: null }] })
    const members = await GNZip.readZip(zip)
    const metaRaw = members['federwerk.json']
    expect(metaRaw).toBeTruthy()
    const meta = JSON.parse(new TextDecoder().decode(metaRaw!))
    expect(meta.formatVersion).toBe('federwerk-1')
    expect(meta.title).toBe('Meta')
    expect(meta.pages).toBe(1)
  })

  test('federwerkMeta shape', () => {
    const m = federwerkMeta('X', 3)
    expect(m.format).toBe('federwerk-notebook')
    expect(m.pages).toBe(3)
  })

  test('runsToHtml basics', () => {
    expect(runsToHtml({ runs: [{ text: 'a', bold: true, italic: false, underline: false, strike: false, list: null, align: 'left', font: 'x', size: 24, color: '#000000' }] })).toBe('<b>a</b>')
    expect(runsToHtml({ runs: [] })).toBe('(leerer Text)')
  })

  test('minimal thumbnail is a JPEG', () => {
    const t = makeThumbnail()
    expect(t[0]).toBe(0xff)
    expect(t[1]).toBe(0xd8)
    expect(t[t.length - 1]).toBe(0xd9)
  })
})
