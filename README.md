# Kartenarchiv

Web-App (PWA) zum Scannen, Archivieren und Bewerten von Magic-Karten. Die Sammlung liegt auf dem Gerät und mit Konto zusätzlich in der eigenen Datenbank.

## Preisdaten und frühere Adresse (GitHub Pages, kostenlos)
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

## Betrieb (Vercel und Supabase)
| Teil | Ort |
|---|---|
| App | Vercel, Projekt `kartenarchiv`. Jeder Stand auf `main` geht automatisch online, Einstellungen in `vercel.json` |
| Preise und Decklisten | GitHub Actions erzeugt sie täglich und veröffentlicht sie über GitHub Pages. Vercel leitet `/data/` dorthin weiter, Pages muss also aktiv bleiben |
| Konto und Sicherung | Supabase, Frankfurt. Schema in `supabase/migrations/`, öffentliche Angaben in `app/js/config.js` |

Jede Sicherung ist eine Zeile in `snapshots` und nur für das eigene Konto sichtbar (RLS). `save_snapshot` speichert nur, wenn das Gerät den aktuellen Stand kennt; sonst fragt die App. In Supabase muss unter *Authentication → URL Configuration* die Adresse der App als Site URL stehen.

## Aufbau
`app/js/decks.js` (Decks), `deckrules.js` (Regeln und Listen), `model.js` (Datenformat), `ui.js` (Oberfläche). Schrift: Alegreya, OFL.

Tests: `npm test`. Texterkennung aktualisieren: `npm install && npm run vendor`.

Inoffizieller Fan-Inhalt, nicht von Wizards of the Coast genehmigt. Tesseract.js: Apache-2.0.
