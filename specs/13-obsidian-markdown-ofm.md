# SPEC-13: Obsidian Markdown (OFM)

- Quelle: Obsidian
- Kategorie: Dokumentformat
- Status: weitgehend umgesetzt (`js/markdown.js`, `js/md-render.js`); `![[Notiz]]` erscheint als Link, nicht eingebettet

## 1. Beschreibung

Grimoire unterstützt Obsidian Flavored Markdown (OFM) als Text-Kern neben dem Canvas-Notizbuch: CommonMark + GFM (Tabellen, Strikethrough, Task-Listen, Autolinks) plus Obsidian-Erweiterungen — Wikilinks `[[...]]`, Embeds `![[...]]`, Callouts `> [!note]`, Highlights `==...==`, Kommentare `%%...%%`. Ziel ist verlustfreier Roundtrip: OFM parsen → rendern → zurück serialisieren, ohne Obsidian-Syntax beim Editieren zu zerstören.

## 2. UI / Verhalten / Aufbau (mit Schema/Beispiel wo relevant)

Unterstützte Syntax (MVP-Umfang):

```markdown
# Titel

Wikilink: [[Notizname]] | [[Notizname|Alias]] | [[Notiz#Überschrift]] | [[Notiz#^block-id]]
Embed: ![[bild.png|300]] | ![[Notizname#Abschnitt]]
Callout:
> [!note] Titel
> Inhalt
> [!warning]- eingeklappt mit Minus

Highlight: ==wichtig==
Kommentar: %%intern, wird nicht gerendert%%
Task: - [ ] offen / - [x] erledigt / - [/] halb
Fußnote: Text[^1] … [^1]: Quelle
```

Verhalten:

- Lesemodus rendert Wikilinks als klickbare Links (unresolved = eigene CSS-Klasse), Embeds inline (Bild mit Breite, Notiz-Transklusion gerendert).
- Quellmodus lässt Rohtext unverändert; Live-Preview optional (Grimoire-Aufwand, nicht MVP).
- Callout-Typen MVP: `note`, `tip`, `warning`, `caution/danger`, `info`, `example`, `quote`; unbekannte Typen fallen auf `note` zurück.
- Falt-Suffix: `> [!note]-` (eingeklappt) und `> [!note]+` (ausgeklappt).
- Block-Referenz: `^block-id` am Absatzende; `[[Notiz#^block-id]]` springt dorthin.
- Serialisierung: AST → Markdown muss Wikilink-Ziele, Aliase, Embed-Breiten und Callout-Header byte-identisch erhalten.

Parser-Pipeline (Schema):

```text
Rohtext → Tokenizer (GFM) → OFM-Layer (Wikilink/Embed/Callout/Highlight/Comment) → AST → Renderer (HTML) / Serializer (Markdown)
```

## 3. User-Story

Als Grimoire-Nutzerin möchte ich Obsidian-Notizen mit Wikilinks, Embeds und Callouts öffnen und weiterbearbeiten, damit mein Vault in Grimoire lesbar bleibt und ich beim Zurückwechseln nach Obsidian keine Formatierung verliere.

## 4. Akzeptanzkriterien (5-7 Checkboxen)

- [ ] GFM (Tabellen, `~~strike~~`, `- [ ]`-Tasks, Autolinks) rendert korrekt.
- [ ] `[[Ziel]]`, `[[Ziel|Alias]]`, `[[Ziel#Header]]`, `[[Ziel#^block]]` werden erkannt; unaufgelöste Ziele erhalten eine `is-unresolved`-Markierung.
- [ ] `![[bild.png|300]]` rendert ein Bild mit Breite 300; `![[Note]]` bettet die Notiz gerendert ein.
- [ ] Callouts `> [!note]`/`tip`/`warning`/etc. rendern mit Titel + Body; `-`/`+`-Faltung funktioniert.
- [ ] `==highlight==` und `%%comment%%` (nicht gerendert) funktionieren; Roundtrip verändert die Quelle nicht.
- [ ] Roundtrip-Test: Parsen → Serialisieren ist für alle Beispiel-Snippets byte-identisch.
- [ ] Unbekannte/fehlerhafte OFM-Syntax (z. B. `[[offen`) crasht nicht, sondern fällt auf Plain-Text zurück.
