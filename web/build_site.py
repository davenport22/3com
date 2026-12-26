"""Assemble web/index.html from web/src/index.html and the map fragments in web/map/out.
    python3 map/build_map.py && python3 build_site.py
"""
import json, os, urllib.parse
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, 'src', 'index.html')).read()
out = os.path.join(HERE, 'map', 'out')
frag = {k: open(os.path.join(out, k + '.svg')).read() for k in ('defs', 'map_h', 'map_v', 'map_start', 'map_trees')}
facts = json.load(open(os.path.join(out, 'facts.json')))

TITLE = 'Windschatten · Langer Lauf'
LOC = 'Praterstern, Beginn Hauptallee, 1020 Wien'
DESC = ('17,6 km (2 Runden Hauptallee bis zum Lusthaus und retour) oder 8,8 km (1 Runde). GA1. '
        'Gruppe 1: 6:15-5:45 min/km, Gruppe 2: 5:45-5:15 min/km. Findet statt, egal wer zusagt. '
        'Abgesagt nur bei Glatteis, dann steht es am Freitagabend in der Gruppe.')
def ics_escape(s): return s.replace('\\', '\\\\').replace(';', '\\;').replace(',', '\\,').replace('\n', '\\n')
ics = '\r\n'.join([
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Windschatten Wien//Samstag//DE', 'CALSCALE:GREGORIAN',
    'BEGIN:VTIMEZONE', 'TZID:Europe/Vienna',
    'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'TZNAME:CEST', 'DTSTART:19700329T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
    'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'TZNAME:CET', 'DTSTART:19701025T030000',
    'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD', 'END:VTIMEZONE',
    'BEGIN:VEVENT', 'UID:samstag-20270109@windschatten.wien', 'DTSTAMP:20261226T000000Z',
    'DTSTART;TZID=Europe/Vienna:20270109T090000', 'DTEND;TZID=Europe/Vienna:20270109T110000',
    'RRULE:FREQ=WEEKLY;BYDAY=SA', 'SUMMARY:' + ics_escape(TITLE), 'LOCATION:' + ics_escape(LOC),
    'GEO:48.216938;16.392555', 'DESCRIPTION:' + ics_escape(DESC),
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + ics_escape(TITLE), 'TRIGGER:-PT12H', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', ''])
def fold(line):
    # RFC 5545: lines longer than 75 octets are folded with CRLF + space
    out, cur = [], b''
    for ch in line:
        c = ch.encode()
        if len(cur) + len(c) > (75 if not out else 74):
            out.append(cur); cur = b''
        cur += c
    out.append(cur)
    return b'\r\n '.join(out).decode()
ics = '\r\n'.join(fold(l) for l in ics.split('\r\n'))
open(os.path.join(HERE, 'windschatten-samstag.ics'), 'w', newline='').write(ics)
ics_href = 'windschatten-samstag.ics'
gcal = ('https://calendar.google.com/calendar/render?action=TEMPLATE'
        '&text=' + urllib.parse.quote(TITLE) +
        '&dates=20270109T090000/20270109T110000&ctz=Europe/Vienna'
        '&recur=' + urllib.parse.quote('RRULE:FREQ=WEEKLY;BYDAY=SA') +
        '&location=' + urllib.parse.quote(LOC) + '&details=' + urllib.parse.quote(DESC))

_imp = os.path.join(HERE, 'impressum.json')
if not os.path.exists(_imp):
    raise SystemExit('web/impressum.json fehlt: {"name", "street", "city", "mail"} für Impressum im Footer')
IMP = json.load(open(_imp))
def de_int(n): return f"{n:,}".replace(',', '.')
html = (src.replace('<!--map:defs-->', frag['defs']).replace('<!--map:h-->', frag['map_h'])
           .replace('<!--map:v-->', frag['map_v']).replace('<!--map:start-->', frag['map_start'])
           .replace('<!--map:trees-->', frag['map_trees']).replace('<!--ics-->', ics_href)
           .replace('<!--gcal-->', gcal.replace('&', '&amp;'))
           .replace('<!--imp:name-->', (IMP['name'] + ', ') if IMP.get('name') else '').replace('<!--imp:street-->', IMP['street'])
           .replace('<!--imp:city-->', IMP['city']).replace('<!--imp:mail-->', IMP['mail'])
           .replace('<!--fact:chest-->', de_int(round(facts['chestnuts'], -1))))
assert '<!--' not in html.replace('<!--[', ''), 'unreplaced marker'
open(os.path.join(HERE, 'index.html'), 'w').write(html)
print('index.html', len(html), 'bytes')
