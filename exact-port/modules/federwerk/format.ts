// GrimoireFormat port: federwerk-1 export metadata + minimal validation. DOM-free.
import { FORMAT_VERSION } from './types.ts'

export const SCHEMA_URL = './federwerk.schema.json'
export const FORMAT_DOC = './FEDERWERK_FORMAT.md'

export interface FormatMeta { $schema: string; formatVersion: string; formatDoc: string; _ai: AiHint }
export interface AiHint { format: string; version: string; schema: string; doc: string; fields: Record<string, string>; promptHint: string }

export function fieldDocs(): Record<string, string> {
  return {
    books: 'Alle Dokumente (Bücher); Single-Book-Export enthält die Book-Felder oben.',
    folders: 'Ordner (id,name,parentId,createdAt,updatedAt); book.folderId=null = Unsortiert.',
    openBookId: 'Zuletzt geöffnetes Buch.', openPageId: 'Zuletzt geöffnete Seite.',
    book: 'id,title,paper,updatedAt,folderId,lang,kind?,pages[],cards?,deckOptions?,reviewLog?.',
    page: 'id,strokes,texts,images,bg,size?.', strokes: 'Freihand-Striche; Punkte absolut in Canvas-px.',
    texts: 'Textboxen normalisiert 0..1; html sanitisiert.', images: 'Bilder normalisiert 0..1; src dataURL|blob|app-pfad.',
    bg: 'Seitenhintergrundbild oder null.', folderId: 'Ordner-ID oder null.', kind: 'notebook|flashcards.',
    cards: 'Karteikarten SM-2.', deckOptions: 'newPerDay,maxReviewsPerDay.', reviewLog: 'Lern-Log {t,g,id}.',
  }
}

export function aiHint(): AiHint {
  return {
    format: 'federwerk-notebook', version: FORMAT_VERSION, schema: SCHEMA_URL, doc: FORMAT_DOC,
    fields: fieldDocs(),
    promptHint: 'Federwerk-Notizbuch. books→pages→{strokes,texts,images,bg}. Striche absolut px; Text/Bilder 0..1. kind=notebook|flashcards. Meta-Felder ignorierbar.',
  }
}

export function attachFormatMeta<T extends object>(obj: T): T & FormatMeta {
  const o = obj as T & Partial<FormatMeta>
  o.$schema = SCHEMA_URL; o.formatVersion = FORMAT_VERSION; o.formatDoc = FORMAT_DOC; o._ai = aiHint()
  return o as T & FormatMeta
}

export function validateExport(obj: unknown): string[] {
  const errs: string[] = []
  if (!obj || typeof obj !== 'object') return ['kein Objekt']
  const o = obj as Record<string, unknown>
  const books = Array.isArray(o.books) ? o.books : (Array.isArray(o.pages) ? [o] : null)
  if (!books) { errs.push('books[] oder pages[] fehlt'); return errs }
  books.forEach((b, bi) => {
    const book = b as Record<string, unknown>
    if (!book || !Array.isArray(book.pages)) { errs.push(`books[${bi}].pages[] fehlt`); return }
    ;(book.pages as unknown[]).forEach((p, pi) => {
      const page = p as Record<string, unknown>
      for (const k of ['strokes', 'texts', 'images']) if (!Array.isArray(page[k])) errs.push(`books[${bi}].pages[${pi}].${k}[] fehlt`)
      if (page.bg !== null && typeof page.bg !== 'string') errs.push(`books[${bi}].pages[${pi}].bg`)
      ;((page.strokes as unknown[]) ?? []).forEach((s, si) => {
        const st = s as Record<string, unknown>
        if (!Array.isArray(st.points)) { errs.push(`books[${bi}].pages[${pi}].strokes[${si}].points[]`); return }
        ;(st.points as unknown[]).forEach((pt) => {
          const q = pt as Record<string, unknown>
          if (typeof q.x !== 'number' || typeof q.y !== 'number') errs.push('point.x/y')
          if (q.p !== undefined && (typeof q.p !== 'number' || q.p < 0 || q.p > 1)) errs.push('point.p 0..1')
        })
      })
      ;((page.texts as unknown[]) ?? []).forEach((t) => { if (typeof (t as Record<string, unknown>).html !== 'string') errs.push('text.html') })
      ;((page.images as unknown[]) ?? []).forEach((im) => { if (typeof (im as Record<string, unknown>).src !== 'string') errs.push('image.src') })
    })
  })
  return errs
}
