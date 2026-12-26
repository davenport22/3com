# Windschatten Plattform

Live: https://windschatten.pages.dev/wien

Ein Cloudflare Worker mit D1-Datenbank. Die ganze Oberfläche ist eine Datei (`src/app.html`), der
Server ist eine Datei (`src/worker.js`). Kein Framework, keine Abhängigkeiten.

| Datei | Inhalt |
|---|---|
| `schema.sql` | Tabellen: Städte, Personen, Serien, Termine, Zusagen |
| `src/worker.js` | API, Kalender-Feeds (.ics), Seiten mit Vorschau für WhatsApp |
| `src/app.html` | Oberfläche: Woche, Termin, Serie, Profil, Ich, Anbieten |
| `build.py` | baut `dist/_worker.js` mit eingebetteter Oberfläche |
| `deploy.py` | baut und lädt auf Cloudflare Pages hoch (Projekt `windschatten`) |
| `seed.py` | legt Gastgeber und die Samstagsserie an, einmalig. Der Gastgeber-Link landet in `.host-link` (nicht im Repo) |

## Benachrichtigungen

Absage, Verschiebung oder "findet doch statt" erzeugen einen Hinweis für alle mit Zusage (Tabelle
`notices`, oben in Woche und Ich). Wer Push einschaltet, bekommt zusätzlich einen leeren Web-Push.
Der Service Worker (`/sw.js`) holt den Text über `/api/push/pending`. Dafür braucht der Worker zwei
Variablen, die nicht im Repo liegen: `VAPID_PUBLIC` und `VAPID_PRIVATE_JWK` (Secret). Lokal stehen
sie in `platform/.dev.vars`.

## Lokal testen

```bash
cd platform && python3 build.py
```

```bash
wrangler d1 execute DB --local --file schema.sql
```

```bash
wrangler dev --local --port 8787
```

```bash
python3 seed.py http://localhost:8787
```

## Deploy

```bash
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... python3 platform/deploy.py
```

Schemaänderungen laufen über die D1-Query-API oder `wrangler d1 execute windschatten --remote`.

## Seiten

| Pfad | Was |
|---|---|
| `/wien` | Wochenbrett der Stadt: Serien, nächste vier Wochen, Filter |
| `/s/:id` | Termin: Gruppen, zusagen, wer kommt, teilen, Kalender, Gastgeber-Bereich |
| `/serie/:id` | Serie: nächste Termine, Abo, Verlauf |
| `/p/:id` | Profil: Niveau, nächstes Rennen, Zuverlässigkeit |
| `/ich` | eigene Zusagen, was ich führe, offene Anwesenheit, Benachrichtigungen, zweites Gerät, Profil löschen |
| `/neu`, `/neue-serie` | anbieten |
| `/s/:id.ics`, `/serie/:id.ics`, `/p/:id/termine.ics` | Kalender |
