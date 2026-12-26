"""Build platform/dist/_worker.js: worker code with app HTML and icons embedded.
    python3 platform/build.py
"""
import base64, io, json, os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))

def icon(size):
    # Bildzeichen: Linie mit Abzweig, Punkt in Amber, auf dunklem Grund. iOS rundet selbst ab.
    S = size * 4
    im = Image.new('RGB', (S, S), '#0C1116'); d = ImageDraw.Draw(im)
    w = S * 0.64; sc = w / 34; ox = (S - w) / 2; oy = S / 2 - 8 * sc
    P = lambda x, y: (ox + x * sc, oy + y * sc)
    lw = max(2, round(2.2 * sc))
    for a, b in [((1, 4), (33, 4)), ((18, 4), (25, 12)), ((25, 12), (33, 12))]:
        d.line([P(*a), P(*b)], fill='#E8EDEE', width=lw)
    for x, y in [(25, 12)]:
        r = lw / 2; cx, cy = P(x, y); d.ellipse([cx - r, cy - r, cx + r, cy + r], fill='#E8EDEE')
    r = 3.1 * sc; cx, cy = P(18, 4); d.ellipse([cx - r, cy - r, cx + r, cy + r], fill='#E5A044')
    im = im.resize((size, size), Image.LANCZOS)
    buf = io.BytesIO(); im.save(buf, 'PNG', optimize=True)
    return base64.b64encode(buf.getvalue()).decode()

html = open(os.path.join(HERE, 'src', 'app.html')).read()
worker = open(os.path.join(HERE, 'src', 'worker.js')).read()
icons = {str(n): icon(n) for n in (180, 192, 512)}
for imp, code in [("import { APP_HTML } from './app_html.js';", 'const APP_HTML = ' + json.dumps(html) + ';'),
                  ("import { ICONS } from './icons.js';", 'const ICONS = ' + json.dumps(icons) + ';')]:
    assert imp in worker, imp
    worker = worker.replace(imp, code)
os.makedirs(os.path.join(HERE, 'dist'), exist_ok=True)
open(os.path.join(HERE, 'dist', '_worker.js'), 'w').write(worker)
open(os.path.join(HERE, 'dist', 'icon-512.png'), 'wb').write(base64.b64decode(icons['512']))
print('dist/_worker.js', len(worker), 'bytes')
