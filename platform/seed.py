"""Legt die Startdaten an: Gastgeber-Person und die Samstagsserie.
    python3 platform/seed.py https://windschatten.pages.dev
Der Gastgeber-Link wird in platform/.host-link geschrieben (nicht im Repo).
"""
import json, sys, urllib.request, os
BASE = sys.argv[1].rstrip('/')
def call(path, body=None, token=None, method=None):
    req = urllib.request.Request(BASE + '/api' + path, method=method or ('POST' if body is not None else 'GET'),
        data=json.dumps(body).encode() if body is not None else None,
        headers={'Content-Type': 'application/json', 'Origin': BASE, 'User-Agent': 'windschatten-seed', **({'Authorization': 'Bearer ' + token} if token else {})})
    return json.load(urllib.request.urlopen(req))
city = call('/city/wien')
if any(s['title'] == 'Langer Lauf' for s in city['series']):
    sys.exit('Serie existiert schon, nichts zu tun.')
host = call('/me', {'name': 'Windschatten'})
call('/me', {'bio': 'Der Samstagslauf. Findet statt, egal wer zusagt.'}, host['token'], 'PATCH')
s = call('/series', {
    'title': 'Langer Lauf', 'sport': 'lauf', 'weekday': 6, 'time': '09:00', 'duration': 120, 'starts_on': '2027-01-09',
    'meet': 'Praterstern, Beginn Hauptallee', 'intensity': 'GA1, locker', 'long': '17,6 km', 'short': '8,8 km, Ausstieg nach Runde 1',
    'groups': ['6:15–5:45 min/km', '5:45–5:15 min/km'],
    'description': 'Zweimal die Prater Hauptallee bis zum Lusthaus und zurück, wer kurz läuft, hört nach einer Runde am Start auf. '
                   'Gemeinsamer Start, an der Wende wartet niemand. Abgesagt nur bei Glatteis, dann steht es Freitagabend hier und in der Gruppe.'},
    host['token'])
link = f"{BASE}/geraet#t={host['token']}"
local = 'localhost' in BASE or '127.0.0.1' in BASE
open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '.host-link-local' if local else '.host-link'), 'w').write(link + '\n')
print('Serie', s['id'], 'angelegt. Gastgeber-Link in platform/' + ('.host-link-local' if local else '.host-link'))
