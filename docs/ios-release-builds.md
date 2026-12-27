# Federwerk auf iPhone und iPad

Der iOS-Job in [tauri.yml](../.github/workflows/tauri.yml) baut den Webclient aus
`dist/` in der Tauri-Hülle. Das separate Expo-Projekt unter `ios/` ist an diesem
Release nicht beteiligt. Der Job läuft für veröffentlichte Releases, per manueller
Tag-Auswahl und als Teil von Auto-Release.

## GitHub Releases

Der macOS-26-Runner baut beide WASM-Module und prüft das iPhoneOS-SDK auf Version
26 oder höher. Der Rust-Cache ist nach aktivem Xcode-Build, iPhoneOS-SDK und
Runner-Image partitioniert, damit keine Build-Artefakte mit alten absoluten
Toolchain-Pfaden übernommen werden. Das App-Icon entsteht aus dem Federwerk-SVG
mit dunkelbraunem Hintergrund. Tauri erzeugt mit `ios build --no-sign`
unsignierte Artefakte. Archive bleiben als CI-Artefakt verfügbar; fehlt das
Build-Verzeichnis, wird die Artefaktsuche ohne Fehler übersprungen. Für
TestFlight und den App Store braucht das Projekt einen gesonderten signierten
Build.

Liegt eine IPA vor, prüft der Job die ZIP-Struktur und lädt sie als
`Federwerk.ipa` hoch. [ios-manifest.js](../scripts/ios-manifest.js) erzeugt aus
[apps.json](../apps.json) ein Manifest für genau diesen Tag mit der tatsächlichen
Dateigröße, Downloadadresse und dem Veröffentlichungszeitpunkt des Jobs.
Die statischen Versionsdaten in der Vorlage sind keine aktuelle Release-Auskunft.
Erst nach erfolgreichem IPA-Upload wird das Manifest veröffentlicht.
Ohne IPA lässt der Job beide Uploads aus.

[Update-Manifest des neuesten Releases](https://github.com/Jojoistauchdabei/notes/releases/latest/download/apps.json)

## Abnahme vor der Store-Einreichung

- Signiertes Archiv mit eindeutiger Buildnummer validieren. Im archivierten
  Produkt Icon, Berechtigungen und Datenschutzmanifest kontrollieren.
- Auf iPhone und iPad mit frischer Installation und als Update testen.
  Offline ein Buch erstellen, schreiben, App beenden, neu öffnen und exportieren.
  Auf dem iPad Apple Pencil, Handballenerkennung, Split View und Rotation prüfen.
- WorkOS-Anmeldung aus der nativen App über den Callback bis zur ersten
  erfolgreichen Synchronisierung und Abmeldung prüfen. Nach einem Kontowechsel
  dürfen keine Dokumente oder Entwürfe der vorherigen Sitzung sichtbar sein.
- Datenschutzlink in der App und in App Store Connect, Supportseite, Angaben
  zur Datenverarbeitung und gegebenenfalls Kontolöschung prüfen. Für die
  App Review einen funktionierenden Zugang zu den Organisationsfunktionen bereitstellen.
- Screenshots aus dem signierten Build aufnehmen und TestFlight-Abnahme protokollieren.

[Apple SDK-Vorgaben](https://developer.apple.com/support/upcoming-requirements/) ·
[App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
