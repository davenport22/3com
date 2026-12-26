"""Build the course map fragments for web/index.html from OpenStreetMap data.

    python3 fetch_osm.py      # once, downloads osm/ tiles
    python3 build_map.py      # writes out/*.svg fragments
    python3 ../build_site.py  # injects them into web/index.html

Coordinate frame: u = metres along the Hauptallee from its start at Praterstern towards the
Lusthaus, v = metres to the left of that direction (the Danube side is positive). The overview
map is drawn once in this frame inside <defs>; the phone version reuses it rotated by 90 degrees.

Map data (c) OpenStreetMap contributors, ODbL 1.0.
"""
import glob, json, math, os, pickle, collections
import xml.etree.ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'out')
os.makedirs(OUT, exist_ok=True)

# ---------------------------------------------------------------- data
def load():
    pk = os.path.join(HERE, 'osm.pkl')
    if os.path.exists(pk):
        return pickle.load(open(pk, 'rb'))
    nodes, ways, rels = {}, {}, {}
    for f in sorted(glob.glob(os.path.join(HERE, 'osm', '*.osm'))):
        for _, el in ET.iterparse(f):
            if el.tag == 'node':
                t = {c.get('k'): c.get('v') for c in el.findall('tag')}
                nodes[int(el.get('id'))] = (float(el.get('lat')), float(el.get('lon')), t or None); el.clear()
            elif el.tag == 'way':
                ways[int(el.get('id'))] = ([int(n.get('ref')) for n in el.findall('nd')],
                                           {c.get('k'): c.get('v') for c in el.findall('tag')}); el.clear()
            elif el.tag == 'relation':
                rels[int(el.get('id'))] = ([(m.get('type'), int(m.get('ref')), m.get('role')) for m in el.findall('member')],
                                           {c.get('k'): c.get('v') for c in el.findall('tag')}); el.clear()
    pickle.dump((nodes, ways, rels), open(pk, 'wb'))
    return nodes, ways, rels

nodes, ways, rels = load()

LAT0 = 48.205
KX = 111320 * math.cos(math.radians(LAT0)); KY = 110540
def P(la, lo): return ((lo - 16.41) * KX, (la - LAT0) * KY)
START = (48.2169378, 16.3925551)   # Hauptallee at Praterstern (OSM node 7385856644)
END = (48.1926664, 16.4387069)     # Hauptallee at the Lusthaus (OSM node 13918547141)
A = P(*START); B = P(*END)
_dx, _dy = B[0] - A[0], B[1] - A[1]; _L = math.hypot(_dx, _dy); UX, UY = _dx / _L, _dy / _L

def uv_ll(la, lo):
    x, y = P(la, lo); x -= A[0]; y -= A[1]
    return (x * UX + y * UY, -x * UY + y * UX)
_UV = {}
def uv(n):
    r = _UV.get(n)
    if r is None:
        la, lo = nodes[n][:2]; r = _UV[n] = uv_ll(la, lo)
    return r
def wpts(nd): return [uv(n) for n in nd if n in nodes]

# north on screen in the horizontal frame (x = u, y = -v)
NORTH_H = (UY, -UX)

# ---------------------------------------------------------------- geometry helpers
def simplify(pts, tol):
    if len(pts) < 3 or tol <= 0: return pts
    if pts[0] == pts[-1] and len(pts) > 4:
        far = max(range(len(pts)), key=lambda i: (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2)
        a = simplify(pts[:far + 1], tol); b = simplify(pts[far:], tol)
        return a[:-1] + b
    keep = [False] * len(pts); keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = pts[a], pts[b]; dx, dy = x2 - x1, y2 - y1; n = math.hypot(dx, dy) or 1e-9
        best, bi = -1, -1
        for i in range(a + 1, b):
            x0, y0 = pts[i]; d = abs(dy * x0 - dx * y0 + x2 * y1 - y2 * x1) / n
            if d > best: best, bi = d, i
        if best > tol: keep[bi] = True; stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(pts, keep) if k]

def area(p):
    return abs(sum(p[i][0] * p[i - 1][1] - p[i - 1][0] * p[i][1] for i in range(len(p)))) / 2

def rings_from(way_ids):
    segs = [list(ways[w][0]) for w in way_ids if w in ways]
    rings = []
    while segs:
        cur = segs.pop(0); changed = True
        while cur[0] != cur[-1] and changed:
            changed = False
            for i, s in enumerate(segs):
                if s[0] == cur[-1]: cur += s[1:]
                elif s[-1] == cur[-1]: cur += s[::-1][1:]
                elif s[-1] == cur[0]: cur = s + cur[1:]
                elif s[0] == cur[0]: cur = s[::-1] + cur[1:]
                else: continue
                segs.pop(i); changed = True; break
        rings.append(cur)
    return rings

class Frame:
    """A rectangular window in (u, v) metres drawn at `scale` svg units per metre."""
    def __init__(self, umin, umax, vmin, vmax, scale, q=2):
        self.umin, self.umax, self.vmin, self.vmax, self.S, self.Q = umin, umax, vmin, vmax, scale, q
        self.W = (umax - umin) * scale; self.H = (vmax - vmin) * scale
    def xy(self, u, v): return ((u - self.umin) * self.S, (self.vmax - v) * self.S)
    def touches(self, pts, pad=60):
        us = [p[0] for p in pts]; vs = [p[1] for p in pts]
        return not (max(us) < self.umin - pad or min(us) > self.umax + pad or max(vs) < self.vmin - pad or min(vs) > self.vmax + pad)
    def num(self, n):
        s = f"{n / self.Q:g}"
        if s.startswith('0.'): s = s[1:]
        elif s.startswith('-0.'): s = '-' + s[2:]
        return s
    def path(self, pts, closed):
        Q = self.Q; P2 = []
        for u, v in pts:
            x, y = self.xy(u, v); p = (round(x * Q), round(y * Q))
            if not P2 or p != P2[-1]: P2.append(p)
        if closed and len(P2) > 1 and P2[0] == P2[-1]: P2.pop()
        if len(P2) < (3 if closed else 2): return ''
        rel = []
        for a, b in zip(P2, P2[1:]):
            sx, sy = self.num(b[0] - a[0]), self.num(b[1] - a[1])
            rel.append(sx + ('' if sy.startswith('-') else ' ') + sy)
        d = 'M' + self.num(P2[0][0]) + ' ' + self.num(P2[0][1]) + 'l' + ' '.join(rel)
        return d.replace(' -', '-') + ('z' if closed else '')
    def dots(self, pts):
        """Zero-length subpaths; drawn with a round line cap they become dots of stroke-width size."""
        Q = self.Q; out = []; last = None
        for u, v in sorted(pts, key=lambda p: (round(p[1] / 40), p[0])):
            x, y = self.xy(u, v); p = (round(x * Q), round(y * Q))
            if last is None: out.append('M' + self.num(p[0]) + ' ' + self.num(p[1]) + 'h0')
            else:
                sx, sy = self.num(p[0] - last[0]), self.num(p[1] - last[1])
                out.append('m' + sx + ('' if sy.startswith('-') else ' ') + sy + 'h0')
            last = p
        return ''.join(out)

# ---------------------------------------------------------------- feature extraction
def classify():
    """Yield (layer, kind, node list, simplify tolerance, min area)."""
    water_rel, green_rel = set(), set()
    feats = []
    for rid, (mem, t) in rels.items():
        if t.get('type') != 'multipolygon': continue
        outer = [r for (ty, r, role) in mem if ty == 'way' and role in ('outer', '')]
        inner = [r for (ty, r, role) in mem if ty == 'way' and role == 'inner']
        if t.get('natural') == 'water' or t.get('waterway') == 'riverbank' or t.get('water'):
            water_rel |= {r for (ty, r, role) in mem if ty == 'way'}
            feats += [('water', 'poly', ring, 3, 0) for ring in rings_from(outer)]
            feats += [('island', 'poly', ring, 3, 0) for ring in rings_from(inner)]
        elif t.get('landuse') == 'forest' or t.get('natural') in ('wood', 'scrub'):
            feats += [('wood', 'poly', ring, 3, 800) for ring in rings_from(outer)]
        elif t.get('landuse') in ('meadow', 'grass') or t.get('leisure') == 'park':
            feats += [('meadow', 'poly', ring, 3, 1500) for ring in rings_from(outer)]
        elif 'building' in t:
            feats += [('building', 'poly', ring, 2, 150) for ring in rings_from(outer)]
    MAJOR = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'trunk_link', 'primary_link'}
    MINOR = {'secondary_link', 'tertiary_link', 'residential', 'unclassified', 'living_street', 'pedestrian'}
    for wid, (nd, t) in ways.items():
        closed = len(nd) > 3 and nd[0] == nd[-1]
        hw = t.get('highway')
        if closed and t.get('natural') == 'water' and wid not in water_rel:
            feats.append(('water', 'poly', nd, 2, 0))
        elif closed and t.get('landuse') == 'forest' or closed and t.get('natural') in ('wood', 'scrub'):
            feats.append(('wood', 'poly', nd, 3, 800))
        elif closed and (t.get('landuse') in ('meadow', 'grass', 'village_green') or t.get('leisure') == 'park'):
            feats.append(('meadow', 'poly', nd, 3, 1500))
        elif closed and 'building' in t:
            feats.append(('building', 'poly', nd, 2, 150))
        elif closed and t.get('leisure') == 'stadium':
            feats.append(('stadium', 'poly', nd, 1, 0))
        elif t.get('tunnel') in ('yes', 'building_passage') or t.get('layer', '0').startswith('-'):
            continue
        elif hw in ('motorway', 'motorway_link'):
            feats.append(('motorway', 'line', nd, 2, 0))
        elif hw in MAJOR and t.get('name') != 'Hauptallee':
            feats.append(('road', 'line', nd, 2, 0))
        elif hw in MINOR and t.get('name') != 'Hauptallee':
            feats.append(('street', 'line', nd, 2, 0))
        elif hw in ('footway', 'cycleway', 'path', 'track', 'bridleway', 'service') and not t.get('area'):
            feats.append(('path', 'line', nd, 1, 0))
        elif hw == 'platform' or t.get('railway') == 'platform':
            if closed: feats.append(('platform', 'poly', nd, 1, 0))
        elif t.get('railway') in ('rail', 'subway', 'light_rail') and t.get('service') not in ('yard', 'siding', 'spur', 'crossover'):
            feats.append(('rail', 'line', nd, 2, 0))
        elif t.get('railway') == 'tram':
            feats.append(('tram', 'line', nd, 2, 0))
    return feats

FEATS = classify()
TREES = [(uv_ll(la, lo), (t.get('species:de') or t.get('genus:de') or ''))
         for (la, lo, t) in nodes.values() if t and t.get('natural') == 'tree']

def is_allee_tree(u, v): return -60 < u < ALLEE_LEN + 60 and abs(v) < 32

# Hauptallee centre line
_h = [(w, nd) for w, (nd, t) in ways.items() if t.get('name') == 'Hauptallee' and t.get('highway')]
_pts = sorted({uv(n) for w, nd in _h for n in nd}, key=lambda p: p[0])
# the first metres contain short connector ways of the Praterstern junction; keep the centre line only
ALLEE = simplify([p for p in _pts if p[0] >= -5 and (p[0] > 80 or abs(p[1]) < 3)], 0.8)
ALLEE_LEN = sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(ALLEE, ALLEE[1:]))

def point_at(dist):
    acc = 0
    for a, b in zip(ALLEE, ALLEE[1:]):
        seg = math.hypot(b[0] - a[0], b[1] - a[1])
        if acc + seg >= dist:
            t = (dist - acc) / seg; return (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]))
        acc += seg
    return ALLEE[-1]

def render_layers(fr, wanted, tol_scale=1.0, path_min_len=0):
    out = collections.defaultdict(list)
    for layer, kind, nd, tol, minarea in FEATS:
        if layer not in wanted: continue
        pts = wpts(nd)
        if len(pts) < 2 or not fr.touches(pts): continue
        if kind == 'poly':
            if len(pts) < 3 or (minarea and area(pts) < minarea): continue
            d = fr.path(simplify(pts, tol * tol_scale), True)
        else:
            if path_min_len and sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:])) < path_min_len: continue
            d = fr.path(simplify(pts, tol * tol_scale), False)
        if d: out[layer].append(d)
    return {k: ''.join(v) for k, v in out.items()}

ORDER = ['meadow', 'wood', 'water', 'island', 'platform', 'building', 'stadium', 'path', 'street', 'road',
         'motorway', 'tram', 'rail']
CLS = dict(meadow='m-mead', wood='m-wood', water='m-water', island='m-isl', platform='m-plat', building='m-bld',
           stadium='m-stad', path='m-path', street='m-str', road='m-rd', motorway='m-mw', tram='m-tram', rail='m-rl')

def layer_markup(L):
    return ''.join(f'<path class="{CLS[k]}" d="{L[k]}"/>' for k in ORDER if L.get(k))

def esc(s): return s.replace('&', '&amp;').replace('<', '&lt;')

# ---------------------------------------------------------------- 1. overview (horizontal frame, in <defs>)
OV = Frame(-720, 4880, -950, 1150, 0.25, q=2)
ov_layers = render_layers(OV, {'meadow', 'wood', 'water', 'island', 'building', 'stadium', 'street', 'road',
                               'motorway', 'rail'}, tol_scale=1.2)
park = [p for p, s in TREES if OV.touches([p], 0) and not is_allee_tree(*p)]
allee_t = [p for p, s in TREES if OV.touches([p], 0) and is_allee_tree(*p)]
geo = ('<g id="geo">' + layer_markup(ov_layers) +
       f'<path class="m-pt" d="{OV.dots(park)}"/>' +
       f'<path class="m-at" d="{OV.dots(allee_t)}"/></g>')
defs = ('<svg class="map-defs" width="0" height="0" aria-hidden="true" focusable="false">'
        f'<defs>{geo}</defs></svg>')

def overview(orient):
    W, H = OV.W, OV.H
    if orient == 'h':
        T = lambda x, y: (x, y); vb = (W, H); use = '<use href="#geo"/>'
    else:
        T = lambda x, y: (H - y, x); vb = (H, W); use = f'<use href="#geo" transform="matrix(0 1 -1 0 {H:g} 0)"/>'
    f = lambda v: f"{v:.1f}".rstrip('0').rstrip('.')
    pt = lambda u, v: T(*OV.xy(u, v))
    route = ' '.join(f"{f(x)},{f(y)}" for x, y in (pt(u, v) for u, v in ALLEE))
    parts = [f'<svg class="map map-{orient}" viewBox="0 0 {f(vb[0])} {f(vb[1])}" role="img" '
             f'aria-labelledby="map-{orient}-t"><title id="map-{orient}-t">Karte der Strecke: Prater Hauptallee '
             f'vom Praterstern bis zum Lusthaus, {ALLEE_LEN/1000:.1f} Kilometer, dazwischen Kilometermarken.</title>',
             use,
             f'<polyline class="m-halo" points="{route}"/>',
             f'<polyline class="m-route" pathLength="1" points="{route}"/>']
    # km ticks
    for k in range(1, 5):
        u, v = point_at(k * 1000)
        a = pt(u, v - 7); b = pt(u, v + 7)
        parts.append(f'<line class="m-tick" x1="{f(a[0])}" y1="{f(a[1])}" x2="{f(b[0])}" y2="{f(b[1])}"/>')
        lx, ly = pt(u, v - 62) if orient == 'h' else pt(u, v - 40)
        anchor = 'middle' if orient == 'h' else 'end'
        parts.append(f'<text class="m-km" x="{f(lx)}" y="{f(ly)}" text-anchor="{anchor}" dy=".35em">{k} km</text>')
    # start and turn markers
    sx, sy = pt(*ALLEE[0]); ex, ey = pt(*ALLEE[-1])
    rx, ry = pt(*LANDMARKS['riesenrad'])
    parts.append(f'<circle class="m-poi" cx="{f(rx)}" cy="{f(ry)}" r="{4 if orient == "h" else 6}"/>')
    parts.append(f'<circle class="m-start" cx="{f(sx)}" cy="{f(sy)}" r="4.2"/>')
    parts.append(f'<circle class="m-turn" cx="{f(ex)}" cy="{f(ey)}" r="3.6"/>')
    # labels: (text, u, v, class, anchor_h, anchor_v)
    lm = LANDMARKS
    labels = [
        ('Praterstern', lm['praterstern'][0] - 30, lm['praterstern'][1] + 120, 'm-lbl m-lbl-key', 'end', 'end'),
        ('Treffpunkt 09:00', 40, 60, 'm-lbl m-lbl-sig', 'start', 'start'),
        ('Riesenrad', lm['riesenrad'][0] + 30, lm['riesenrad'][1] + 40, 'm-lbl', 'start', 'middle'),
        ('Ernst-Happel-Stadion', lm['stadion'][0], lm['stadion'][1] + 175, 'm-lbl', 'middle', 'middle'),
        ('Wende 4,4 km', ALLEE[-1][0] + 34, ALLEE[-1][1], 'm-lbl m-lbl-sig', 'start', 'middle'),
        ('Lusthaus', ALLEE[-1][0] + 34, ALLEE[-1][1] - 62, 'm-lbl m-lbl-key', 'start', 'middle'),
        ('Donau', 3550, 1045, 'm-lbl m-lbl-water', 'middle', 'middle'),
        ('Donaukanal', 850, -800, 'm-lbl m-lbl-water', 'middle', 'middle'),
        ('Heustadelwasser', 2500, -200, 'm-lbl m-lbl-water', 'middle', 'middle'),
        ('A23', 3200, -600, 'm-lbl m-lbl-small', 'start', 'middle'),
        ('Leopoldstadt', -470, 420, 'm-lbl m-lbl-area', 'middle', 'middle'),
        ('Prater Hauptallee', 1500, 34, 'm-lbl m-lbl-small', 'middle', 'end'),
    ]
    if orient == 'v':  # phone: fewer, re-anchored labels
        labels = [
            ('Praterstern', lm['praterstern'][0] - 120, lm['praterstern'][1] + 40, 'm-lbl m-lbl-key', 'start', 'end'),
            ('Treffpunkt 09:00', -10, -60, 'm-lbl m-lbl-sig', 'end', 'middle'),
            ('Riesenrad', lm['riesenrad'][0] + 60, lm['riesenrad'][1] + 40, 'm-lbl', 'start', 'middle'),
            ('Stadion', lm['stadion'][0], lm['stadion'][1] + 60, 'm-lbl', 'start', 'middle'),
            ('Lusthaus', lm['lusthaus'][0] + 160, lm['lusthaus'][1] + 40, 'm-lbl m-lbl-key', 'start', 'middle'),
            ('Wende 4,4 km', lm['lusthaus'][0] + 160, lm['lusthaus'][1] - 50, 'm-lbl m-lbl-sig', 'end', 'middle'),
            ('Donau', 2400, 1010, 'm-lbl m-lbl-water', 'middle', 'middle'),
            ('Donaukanal', 1100, -820, 'm-lbl m-lbl-water', 'middle', 'middle'),
            ('A23', 3180, -520, 'm-lbl m-lbl-small', 'middle', 'middle'),
        ]
    for text, u, v, cls, ah, av in labels:
        x, y = pt(u, v)
        if orient == 'v' and 'water' in cls:
            parts.append(f'<text class="{cls}" transform="translate({f(x)} {f(y)}) rotate(-90)" text-anchor="middle" dy=".35em">{esc(text)}</text>')
            continue
        dy = {'start': '.9em', 'middle': '.35em', 'end': '-.2em'}[av]
        parts.append(f'<text class="{cls}" x="{f(x)}" y="{f(y)}" text-anchor="{ah}" dy="{dy}">{esc(text)}</text>')
    # north arrow
    nx, ny = NORTH_H if orient == 'h' else (-NORTH_H[1], NORTH_H[0])
    ang = math.degrees(math.atan2(nx, -ny))
    cx, cy = (vb[0] - 26, vb[1] - 26) if orient == 'h' else (vb[0] - 22, 24)
    parts.append(f'<g class="m-north" transform="translate({f(cx)} {f(cy)}) rotate({ang:.1f})">'
                 '<path class="m-needle" d="M0 9V-9M-3.2-5.5L0-9.5L3.2-5.5"/><text y="-14" text-anchor="middle" '
                 f'transform="rotate({-ang:.1f} 0 -17)" dy=".35em">N</text></g>')
    # scale bar 500 m
    bar = 500 * OV.S
    if orient == 'h':
        bx, by = 22, vb[1] - 20
        parts.append(f'<g class="m-scale" transform="translate({bx} {by})"><path d="M0 -3V0H{bar:g}V-3"/>'
                     f'<text x="{bar/2:g}" y="-7" text-anchor="middle">500 m</text></g>')
    parts.append('</svg>')
    return ''.join(parts)

def centroid(wid):
    p = wpts(ways[wid][0]); return (sum(x for x, _ in p) / len(p), sum(y for _, y in p) / len(p))
LANDMARKS = dict(riesenrad=centroid(97979331), stadion=centroid(8078899), lusthaus=centroid(98105904),
                 praterstern=uv_ll(48.2185293, 16.3938648))

# ---------------------------------------------------------------- 2. start detail (Treffpunkt)
def start_detail():
    fr = Frame(-260, 260, -130, 250, 0.9, q=2)
    L = render_layers(fr, {'meadow', 'wood', 'water', 'building', 'platform', 'path', 'street', 'road', 'rail', 'tram'},
                      tol_scale=0.4)
    tr = [p for p, s in TREES if fr.touches([p], 0)]
    f = lambda v: f"{v:.1f}".rstrip('0').rstrip('.')
    seg = [point_at(28)] + [p for p in ALLEE if 28 < p[0] <= 300]
    route = ' '.join(f"{f(x)},{f(y)}" for x, y in (fr.xy(u, v) for u, v in seg + [point_at(300)]))
    sbx, sby = fr.xy(150, -118); sbar = 50 * fr.S
    mx, my = fr.xy(28, 0)
    ex, ey = fr.xy(-90, 129)   # station exit "Prater, Riesenrad" (OSM)
    walk = fr.path([(-90, 129), (-60, 96), (-22, 40), (4, 6), (28, 0)], False)
    out = [f'<svg class="map map-detail" viewBox="0 0 {f(fr.W)} {f(fr.H)}" role="img" aria-labelledby="map-s-t">'
           '<title id="map-s-t">Detailkarte Treffpunkt: vom Ausgang Prater, Riesenrad der Station Praterstern etwa '
           '160 Meter zum Beginn der Hauptallee.</title>',
           layer_markup(L), f'<path class="m-dtree" d="{fr.dots(tr)}"/>',
           f'<polyline class="m-halo" points="{route}"/><polyline class="m-route m-route-static" points="{route}"/>',
           f'<path class="m-walk" d="{walk}"/>',
           f'<g class="m-scale m-sscale" transform="translate({f(sbx)} {f(sby)})"><path d="M0 -4V0H{f(sbar)}V-4"/>'
           f'<text x="{f(sbar / 2)}" y="-8" text-anchor="middle">50 m</text></g>',
           f'<circle class="m-exit" cx="{f(ex)}" cy="{f(ey)}" r="4"/>',
           f'<text class="m-lbl" x="{f(ex + 10)}" y="{f(ey)}" text-anchor="start" dy=".35em">Ausgang Prater, Riesenrad</text>',
           f'<circle class="m-start" cx="{f(mx)}" cy="{f(my)}" r="6"/>',
           f'<text class="m-lbl m-lbl-sig" x="{f(mx + 4)}" y="{f(my + 20)}" text-anchor="start" dy=".7em">Treffpunkt</text>',
           f'<text class="m-lbl m-lbl-key" x="{f(fr.xy(-170, 175)[0])}" y="{f(fr.xy(-170, 175)[1])}" text-anchor="middle">Station Praterstern</text>',
           f'<text class="m-lbl m-lbl-small" x="{f(fr.xy(175, -14)[0])}" y="{f(fr.xy(175, -14)[1])}" text-anchor="middle" dy=".9em">Hauptallee</text>',
           '</svg>']
    return ''.join(out)

# ---------------------------------------------------------------- 3. tree rows at km 1
def tree_detail():
    u0 = 1000; fr = Frame(u0 - 60, u0 + 60, -33, 31, 4.4, q=4)
    f = lambda v: f"{v:.1f}".rstrip('0').rstrip('.')
    crowns = []
    for la, lo, t in nodes.values():
        if not t or t.get('natural') != 'tree': continue
        u, v = uv_ll(la, lo)
        if not fr.touches([(u, v)], 8): continue
        try: d = float(str(t.get('diameter_crown', '6')).split()[0].replace(',', '.'))
        except ValueError: d = 6
        d = min(max(d, 2.5), 16)
        sp = (t.get('species:de') or t.get('genus:de') or '').lower()
        crowns.append((d, u, v, 'kastanie' in sp))
    crowns.sort(reverse=True)
    # the OSM centre line runs on the north side of the asphalt; the paved band sits about 3.5 m to the Danube side
    OFF, ROADW = 3.5, 10
    seg = [point_at(u0 - 70)] + [p for p in ALLEE if u0 - 70 < p[0] < u0 + 70] + [point_at(u0 + 70)]
    road = ' '.join(f"{f(x)},{f(y)}" for x, y in (fr.xy(u, v + OFF) for u, v in seg))
    circ = []
    for d, u, v, ch in crowns:
        x, y = fr.xy(u, v)
        circ.append(f'<circle class="{"m-chest" if ch else "m-other"}" cx="{f(x)}" cy="{f(y)}" r="{f(d / 2 * fr.S)}"/>')
    bx, by = fr.xy(u0 + 33, -31.2)
    bar = 20 * fr.S
    lx, ly = fr.xy(u0 - 57, OFF); rx, ry = fr.xy(u0 + 57, OFF); cx, cy = fr.xy(u0, OFF)
    out = [f'<svg class="map map-trees" viewBox="0 0 {f(fr.W)} {f(fr.H)}" role="img" aria-labelledby="map-t-t">'
           '<title id="map-t-t">Draufsicht auf 120 Meter Hauptallee bei Kilometer 1: Baumkronen in echter Größe und Lage '
           'laut Wiener Baumkataster, vier Reihen auf der Kanalseite, drei auf der Donauseite.</title>',
           f'<polyline class="m-allee-road" points="{road}" style="stroke-width:{f(ROADW * fr.S)}"/>',
           ''.join(circ),
           f'<text class="m-tlbl" x="{f(lx)}" y="{f(ly)}" dy=".35em">← Praterstern</text>',
           f'<text class="m-tlbl" x="{f(rx)}" y="{f(ry)}" dy=".35em" text-anchor="end">Lusthaus →</text>',
           f'<text class="m-tlbl m-tlbl-c" x="{f(cx)}" y="{f(cy)}" dy=".35em" text-anchor="middle">Asphalt</text>',
           f'<g class="m-scale m-tscale" transform="translate({f(bx)} {f(by)})"><rect x="-6" y="-17" width="{f(bar + 12)}" height="21" rx="3"/>'
           f'<path d="M0 -3V0H{f(bar)}V-3"/><text x="{f(bar / 2)}" y="-6" text-anchor="middle">20 m</text></g>',
           '</svg>']
    n_chest = sum(1 for p, s in TREES if is_allee_tree(*p) and 'kastanie' in s.lower())
    n_all = sum(1 for p, s in TREES if is_allee_tree(*p))
    return ''.join(out), n_chest, n_all

# ---------------------------------------------------------------- write
td, n_chest, n_all = tree_detail()
frag = {
    'defs': defs, 'map_h': overview('h'), 'map_v': overview('v'), 'map_start': start_detail(), 'map_trees': td,
}
for k, v in frag.items():
    open(os.path.join(OUT, k + '.svg'), 'w').write(v)
facts = dict(allee_m=round(ALLEE_LEN), chestnuts=n_chest, allee_trees=n_all,
             lit=all(t.get('lit') == 'yes' for w, (nd, t) in ways.items() if t.get('name') == 'Hauptallee' and t.get('highway')))
json.dump(facts, open(os.path.join(OUT, 'facts.json'), 'w'), indent=1)
print(facts); print({k: len(v) for k, v in frag.items()})
