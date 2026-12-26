"""Build platform/dist/_worker.js: worker code with the app HTML embedded.
    python3 platform/build.py
"""
import json, os
HERE = os.path.dirname(os.path.abspath(__file__))
html = open(os.path.join(HERE, 'src', 'app.html')).read()
worker = open(os.path.join(HERE, 'src', 'worker.js')).read()
imp = "import { APP_HTML } from './app_html.js';"
assert imp in worker
worker = worker.replace(imp, 'const APP_HTML = ' + json.dumps(html) + ';')
os.makedirs(os.path.join(HERE, 'dist'), exist_ok=True)
open(os.path.join(HERE, 'dist', '_worker.js'), 'w').write(worker)
print('dist/_worker.js', len(worker), 'bytes')
