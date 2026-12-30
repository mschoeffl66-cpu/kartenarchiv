# Kartenarchiv

Web-App (PWA) zum Scannen, Archivieren und Bewerten von Magic-Karten. Ohne Konto, die Sammlung liegt auf dem Gerät.

## Auf das Handy bringen (GitHub Pages, kostenlos)
1. Repository anlegen und den Inhalt dieses Ordners in den Branch `main` laden (samt `.github`).
2. *Settings → Pages → Source*: **GitHub Actions** wählen.
3. *Actions → App veröffentlichen … → Run workflow*. Danach steht dort die Adresse.
4. Adresse am Handy öffnen: iPhone „Teilen → Zum Home-Bildschirm“, Android „App installieren“.

Der Workflow lädt täglich die Cardmarket-Preisliste neu. In öffentlichen Repositories pausiert GitHub Zeitpläne nach 60 Tagen ohne Aktivität; dann im Reiter *Actions* wieder einschalten. Ohne aktuelle Liste nutzt die App die EUR-Preise von Scryfall.

## Lokal testen
`npm run prices && npm start`, dann http://localhost:8080. Die Kamera braucht HTTPS oder localhost.

## So funktioniert der Scan
| Schritt | Technik | Datei |
|---|---|---|
| Titel- und Fußzeile ausschneiden, Kontrast anheben | Canvas | `app/js/ocr.js` |
| Text lesen (auf dem Gerät) | Tesseract, Englisch + Deutsch | `app/vendor` |
| Set-Code + Nummer = exakte Edition, Titel als Gegenprobe | Scryfall | `app/js/app.js` (`identify`) |
| Sonst: Namen fehlertolerant zuordnen | Trigramme + Levenshtein | `app/js/match.js` |
| Preis über die Cardmarket-Produktnummer | offizielle Preisliste | `tools/cardmarket.mjs`, `app/js/prices.js` |

## Deckbauer
`tools/decks.mjs` bereitet täglich veröffentlichte Listen auf: Turnierdecks der letzten 90 Tage aus [MTG_decklistcache](https://github.com/fbettega/MTG_decklistcache) (GPL-3.0) und Fertigdecks aus [magic-preconstructed-decks-data](https://github.com/taw/magic-preconstructed-decks-data). Spielernamen werden nicht übernommen. Die erzeugte Datei `decks.json` steht wie ihre Quelle unter GPL-3.0. Der Abgleich mit der Sammlung läuft auf dem Gerät (`app/js/suggest.js`).

## Automatische Sicherung
Optional sichert `app/js/cloud.js` Karten, Ordner, Decks und Stapel als `sicherung.json` in ein **privates** Repository. Nötig ist ein Fine-grained Token nur für dieses Repository mit *Contents: Read and write*. Es liegt nur auf dem Gerät. Öffentliche Repositories lehnt die App ab.

## Aufbau
`app/js/decks.js` (Decks), `deckrules.js` (Regeln und Listen), `model.js` (Datenformat), `ui.js` (Oberfläche). Schrift: Alegreya, OFL.

Tests: `npm test`. Texterkennung aktualisieren: `npm install && npm run vendor`.

Inoffizieller Fan-Inhalt, nicht von Wizards of the Coast genehmigt. Tesseract.js: Apache-2.0.
