# Federwerk vor der Veröffentlichung

Lokaler Stand 12b4147, 31.12.2026. Die Nummern folgen den Untertiteln des [ersten Videos](https://vm.tiktok.com/YGWXjDE16/). Geprüft wurden vor allem Weboberfläche und Quellcode. Externe Store-Texte, Produktionskonfiguration und tatsächliche Bearbeitung von Anfragen bleiben offen. Keine rechtliche Freigabe.

| Nr. | Thema | Ergebnis und nächster Schritt |
|---|---|---|
| 1 | Impressum | In den geprüften Webdateien kein Impressum gefunden. Name und E-Mail stehen in datenschutz.html. Anbieterangaben und Erreichbarkeit vor Veröffentlichung klären. |
| 2 | Datenschutz | Offen. datenschutz.html nennt sich Entwurf und bezeichnet Rechtsgrundlagen, Dienstleister, Drittlandübermittlungen und Löschfristen als ungeklärt. |
| 3 | Vertragsbedingungen | Keine separaten Bedingungen gefunden. Für Konten, Synchronisation und Freigaben klären, welche Vereinbarungen gelten. |
| 4 | Widerruf und Erstattung | Kein Kaufablauf in der Webstichprobe gefunden. Bei Store-Verkauf separat prüfen. |
| 5 | Preise und Abos | Kein Abo-Angebot in index.html oder support.html gefunden. Store-Angebote offen. |
| 6 | Tracking | Priorität hoch. js/signup.js aktiviert bei erfolgreicher Kontoerstellung die Analyse. Eine unabhängige Wahl anbieten und Ablehnung testen. |
| 7 | Formulare | index.html ab Zeile 696 bündelt Kontodaten und Nutzungsstatistik. Den Zweck jeweils einzeln erklären. |
| 8 | Datensparsamkeit | Laut datenschutz.html Zeile 39 umfasst der Abgleich auch Name, E-Mail und Organisationszuordnung. Prüfen, ob für Anmeldezahlen aggregierte Werte reichen. |
| 9 | Externe Dienste | WorkOS, PostHog und konfigurierbaren KI-Anbieter getrennt dokumentieren. Der Analyseschalter allein belegt keinen Stopp von Kontenabgleich oder Servermetriken. |
| 10 | Schlüssel und Nutzerdaten | Im KI-Handler in server/index.js kommt der Anbieterschlüssel aus der Serverumgebung. Tests zur Kontentrennung bestanden. Kein umfassender Sicherheitsnachweis. |
| 11 | Auskunft | Kontakt per E-Mail vorhanden. Probeauskunft einschließlich externer Kontodaten steht aus. |
| 12 | Löschung | js/appwrite-files.js ab Zeile 359 bestätigt nur den Eingang. Abschluss einschließlich WorkOS, PostHog und Sicherungen anhand eines Testkontos dokumentieren. |
| 13 | Newsletter | Kein Newsletter im geprüften Webangebot gefunden. |
| 14 | Bewertungen | Keine Kundenbewertungen auf Start- und Supportseite gefunden. |
| 15 | Werbeversprechen | Keine Superlative in der Stichprobe aufgefallen. Die Aussage „Notizen sind nie dabei“ vor Veröffentlichung für alle Analysewege belegen. |
| 16 | Buttons | Löschanfrage klar benannt. Bei der Registrierung fehlt eine gleichwertige Option zum Erstellen ohne Statistik. |
| 17 | Bildbeschreibungen | Alle drei statischen img-Elemente in index.html, datenschutz.html, guest-web.html, present.html und agent.html besitzen alt. Leerer Alternativtext beim Logo neben dem Namen ist plausibel. Dynamische Bilder offen. |
| 18 | Kontraste | In css/info.css erreicht gedämpfter Text auf dem Seitenhintergrund hell 5,99 zu 1 und dunkel 10,50 zu 1. Editor und Zustände separat testen. |
| 19 | Tastatur | Fokusstile auf Infoseiten und Fokus beim Registrieren vorhanden. Beide Editorbereiche in index.html Zeilen 315 und 367 reagieren auf Klick. Paneelwechsel, Dialoge und Fokus-Rückkehr per Tastatur praktisch testen. |
| 20 | Lizenzen | Lizenzdateien für Wörterbücher und PDF.js vorhanden. Für altes_Papier.jpg, Icons und Schriften Herkunft und Nutzungsrechte einzeln dokumentieren. |

## Zusätzliche Kostenprüfung

Vom [zweiten Video](https://vm.tiktok.com/YG7hAss4d/) war nur das Titelbild zum Kostenrisiko einer KI-App auswertbar. Eigene Stichprobe dazu in server/index.js Zeile 835. Der KI-Handler begrenzt die angeforderten Ausgabetokens auf 4096 pro Aufruf. Das allein begrenzt die Gesamtkosten nicht. Bei kostenpflichtigem Modell Tageskontingente, Anbieterbudget und Verhalten bei ausgeschöpftem Budget prüfen.

## Lokale Tests

Alle 25 Tests mit `node --test tests/analytics.test.js tests/account-scope.test.js tests/native-account.test.js` bestanden. Sie prüfen ausgewählte technische Abläufe. Die unabhängige Wahl bei Registrierung und die vollständige Löschung bleiben offen.
