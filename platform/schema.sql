-- Windschatten Plattform, Datenbankschema (Cloudflare D1 / SQLite)
-- Städte von Anfang an im Modell (D-006). Erlösfelder vorbereitet, aber ungenutzt (D-040).

CREATE TABLE IF NOT EXISTS cities (
  slug        TEXT PRIMARY KEY,          -- 'wien'
  name        TEXT NOT NULL,
  tz          TEXT NOT NULL DEFAULT 'Europe/Vienna',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Personen ohne Konto: das Gerät hält einen geheimen Schlüssel, die Datenbank nur dessen Hash.
CREATE TABLE IF NOT EXISTS people (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  token_hash  TEXT NOT NULL UNIQUE,
  city        TEXT NOT NULL DEFAULT 'wien' REFERENCES cities(slug),
  bio         TEXT NOT NULL DEFAULT '',
  levels      TEXT NOT NULL DEFAULT '{}', -- {"lauf":"6:00-5:30 min/km","rad":"28-32 km/h","schwimmen":"2:00/100 m","kraft":""}
  goal_race   TEXT NOT NULL DEFAULT '',
  goal_date   TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Fixe Serien: wöchentlich gleicher Tag, gleiche Zeit, gleicher Ort.
CREATE TABLE IF NOT EXISTS series (
  id          TEXT PRIMARY KEY,
  city        TEXT NOT NULL REFERENCES cities(slug),
  host_id     TEXT NOT NULL REFERENCES people(id),
  title       TEXT NOT NULL,
  sport       TEXT NOT NULL DEFAULT 'lauf',
  weekday     INTEGER NOT NULL,           -- 0 = Sonntag ... 6 = Samstag
  time        TEXT NOT NULL,              -- 'HH:MM'
  duration    INTEGER NOT NULL DEFAULT 90,
  starts_on   TEXT NOT NULL,              -- erstes Datum 'YYYY-MM-DD'
  meet        TEXT NOT NULL,
  intensity   TEXT NOT NULL DEFAULT '',
  long        TEXT NOT NULL DEFAULT '',
  short       TEXT NOT NULL DEFAULT '',
  groups      TEXT NOT NULL DEFAULT '[]', -- ["6:15-5:45 min/km","5:45-5:15 min/km"]
  description TEXT NOT NULL DEFAULT '',
  cost_note   TEXT NOT NULL DEFAULT '',   -- z. B. "Bahnmiete, geteilt durch alle"
  price_cents INTEGER NOT NULL DEFAULT 0, -- vorbereitet für spätere Erlösmodelle, derzeit immer 0
  status      TEXT NOT NULL DEFAULT 'aktiv', -- aktiv | pausiert
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Einzelne Termine: Instanzen einer Serie oder freie Angebote unter der Woche.
CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  city        TEXT NOT NULL REFERENCES cities(slug),
  series_id   TEXT REFERENCES series(id),
  host_id     TEXT NOT NULL REFERENCES people(id),
  date        TEXT NOT NULL,
  time        TEXT NOT NULL,
  duration    INTEGER NOT NULL DEFAULT 60,
  title       TEXT NOT NULL,
  sport       TEXT NOT NULL DEFAULT 'lauf',
  intensity   TEXT NOT NULL DEFAULT '',
  meet        TEXT NOT NULL,
  long        TEXT NOT NULL DEFAULT '',
  short       TEXT NOT NULL DEFAULT '',
  groups      TEXT NOT NULL DEFAULT '[]',
  note        TEXT NOT NULL DEFAULT '',
  cost_note   TEXT NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT '',   -- '' | abgesagt
  off_note    TEXT NOT NULL DEFAULT '',
  attendance_done INTEGER NOT NULL DEFAULT 0,
  guests      INTEGER NOT NULL DEFAULT 0,     -- ohne Zusage dazugekommen
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS sessions_city_date ON sessions(city, date);
CREATE INDEX IF NOT EXISTS sessions_series ON sessions(series_id, date);

CREATE TABLE IF NOT EXISTS commits (
  session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  person_id   TEXT NOT NULL REFERENCES people(id),
  grp         INTEGER NOT NULL DEFAULT 0,
  attended    INTEGER,                    -- NULL = nicht erfasst, 1 = da, 0 = nicht da
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (session_id, person_id)
);
CREATE INDEX IF NOT EXISTS commits_person ON commits(person_id);

INSERT OR IGNORE INTO cities (slug, name) VALUES ('wien', 'Wien');

-- Web-Push: ein Eintrag je Gerät. Gesendet wird ein leerer Push, das Gerät holt die Nachricht selbst ab.
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint    TEXT PRIMARY KEY,
  person_id   TEXT NOT NULL REFERENCES people(id),
  p256dh      TEXT NOT NULL DEFAULT '',
  auth        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS push_person ON push_subs(person_id);

-- Hinweise an Personen: Absage, findet doch statt, Zeit oder Ort geändert.
CREATE TABLE IF NOT EXISTS notices (
  id          TEXT PRIMARY KEY,
  person_id   TEXT NOT NULL REFERENCES people(id),
  session_id  TEXT NOT NULL,
  kind        TEXT NOT NULL,              -- abgesagt | wieder | geaendert
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  seen        INTEGER NOT NULL DEFAULT 0,
  pushed      INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS notices_person ON notices(person_id, seen);
