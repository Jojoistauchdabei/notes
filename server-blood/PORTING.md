# Port des Federwerk-Servers von Node nach Blood

Ziel: gleiches Verhalten wie `.ref/server` (eingefrorene Node-Vorlage), aber sparsam.
Der Client bleibt unverändert, deshalb zählen Pfade, Statuscodes, JSON-Feldnamen,
Feldreihenfolge, deutsche Fehlertexte und Dateiformate **exakt**.

## Arbeitsweise

- Du arbeitest nur in deiner eigenen Kopie dieses Ordners. Ändere nichts im Repo
  (der Hauptordner) (dort arbeiten andere Sitzungen). Kein git, kein Push.
- Lege deine Dateien unter `src/` an (`namespace federwerk.<modul>`). `native.blood`, `db*.blood`,
  `web.blood`, `net.blood`, `crypto.blood`, `auth.blood`, `events.blood`, `server.blood` sind
  gemeinsam: nur ergänzen, wenn es nicht anders geht, und im Bericht als Diff nennen.
- Verdrahtung in `router.blood`/`main.blood` machst du in deiner Kopie zum Testen und nennst
  sie im Bericht. Einstieg je Modul:
  `pub fn route(req: http.Request, path: str, method: str, user: federwerk.auth.User) -> Option<federwerk.router.Answer>`
  (`.None` = nicht zuständig).
- Innere Schleife: `blood test`, am Ende `blood check && blood lint && blood build -o /tmp/<modul>-server`.
  Schreibe Blood-Tests für die Logik und prüfe per HTTP gegen den Node-Server
  (`node .ref/server/index.js`, eigener Port, Wegwerf-Datenverzeichnis per `mktemp -d`):
  gleiche Anfragen an beide, Antworten vergleichen. Nie echte Nutzerdaten, nie echte Fremdserver;
  Fremdserver als lokale Attrappe (`node:http`) nachbauen.
- Die RAM-Lage ist knapp (andere Agenten bauen parallel): nicht mehr als einen Build gleichzeitig.

## Bausteine

| Zweck | Benutzen |
|---|---|
| Fehler an den Client | `fail federwerk.web.err(404, "…")`; SQL-Fehler: `catch { e => fail federwerk.web.sql(e) }` |
| JSON lesen | `web.body_json(req, max)`, `web.text/truthy/number/int_or/has` (JS-Semantik von `String(x \|\| '')` usw.) |
| JSON schreiben | `web.obj([("k", web.s("v"))])`, `web.json(200, v)`; große Texte direkt mit `web.json_text` |
| Umgebung | `web.env("FW_X")` (Dienst `federwerk.web.Vars`, nicht `std.sys.Env`) |
| SQLite | `federwerk.db.Db.docs(user)? .all/.one/.exec/.tx`, Werte als `federwerk.db.Val` |
| Prüfen-dann-Schreiben | `federwerk.db.atomic() { ... }` = synchroner Abschnitt in Node. Nie um Netz oder scrypt |
| Ausgehendes HTTP/SMTP | `federwerk.net.send` / `send_mail` / `lookup` (libcurl, blockiert den Worker) |
| Krypto | `federwerk.crypto`, AES-GCM über `federwerk.native.Sys.gcm` (OpenSSL). Kein `std.crypto` |
| Live-Meldung | `federwerk.events.Live.notify(user, "docs", "")`, `notify_share(share, sender)` |

Speicher: Dokumente sind bis 64 MB groß. Keine unnötigen Kopien, keinen DOM bauen, wenn
`std.json.Cursor` reicht, Spalten mit `Row.take_text` herausnehmen, Caches fest begrenzen.

## Blood-Fallen, die schon Zeit gekostet haben

- Skill lesen: `~/.blood/toolchains/v0.0.26/share/skill/SKILL.md`, Referenzen daneben, `blood guide <thema>`,
  `blood map --sig 'std.text.*'`. Quelltext: `~/.local/share/blood/std` und `pkg`.
- Closures mit Fehlern: innen `?`. Bei `m.with { … }` (Mutex) außen **kein** `?`, bei
  `federwerk.db.atomic() { … }?` und `h.tx() { … }?` außen **mit** `?`.
- Layer-`let` darf nur ein Funktionsaufruf sein: Hilfsfunktion schreiben. `Mutex` ist linear, also
  `defer drop(move state)`; Muster siehe `events.blood` und `auth.blood`.
- Worker-Dienste müssen `shareable` sein. Nie `SseHub.push_to` unter einem Mutex.
- `e => …` über mehrere Fehlertypen kann den Fehler nur weiterwerfen, nicht lesen.
- `str` geht direkt als `[u8]`. `catch` steht in derselben Zeile wie der Ausdruck.
- Slices eines lokalen `str` vor dem Zurückgeben mit `.clone()` lösen.
- Traps beenden den ganzen Prozess: bei Eingaben von außen kein `v[i]` ohne Prüfung, keine
  ungeprüfte Arithmetik auf Client-Zahlen (`checked_add`), kein `s[a..b]` mitten in ein Zeichen.
- `std.Map` mit fremden Schlüsseln: `std.SecureMap`.

## Bericht am Ende (kurz)

1. Dateien, die übernommen werden sollen (absolute Pfade in deiner Kopie).
2. Exakte Verdrahtung für `router.blood`, `main.blood`, `server.blood` inkl. `needs`.
3. Änderungen an gemeinsamen Dateien als Diff.
4. Was gegen Node verglichen wurde und mit welchem Ergebnis; bekannte Abweichungen ehrlich nennen.
