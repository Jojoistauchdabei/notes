# Federwerk Wörterbücher

Federwerk verwendet lokale Hunspell-Wörterbücher für Deutsch und Englisch.
Die `.aff`-Dateien enthalten Flexions- und Wortbildungsregeln; dadurch werden
auch viele gebeugte Formen geprüft, ohne jede Form einzeln aufzulisten.

- Deutsch: `dictionary-de` 3.0.0, aus `wooorm/dictionaries` / j3e.de,
  lizenziert unter GPL-2.0 oder GPL-3.0. Lizenztext: `LICENSE.de`.
- Englisch: `dictionary-en` 4.0.0, aus `wooorm/dictionaries` /
  wordlist.aspell.net, lizenziert unter MIT und BSD. Lizenztexte:
  `LICENSE.en`.
- `chat-words.json` enthält wiederholt verwendete Wortformen aus 142
  verfügbaren primären T3-Unterhaltungen (905 Nutzernachrichten). Es enthält
  keine ganzen Nachrichten. 15 gekürzte Nachrichten konnten nicht vollständig
  ausgewertet werden. Nahe Treffer zu Wörterbuchvorschlägen werden beim Laden
  nicht als persönliche Wörter zugelassen.

Die Daten werden lokal geladen und können offline verwendet werden. Das
Wörterbuch wird nicht an den Server geschickt.
