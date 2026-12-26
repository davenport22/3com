"""Baut und deployt die Plattform auf Cloudflare Pages (Projekt windschatten, D1-Binding DB).
    CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... python3 platform/deploy.py
Der Worker geht als _worker.js direkt im Deployment mit, ohne Asset-Upload.
"""
import json, os, subprocess, sys
HERE = os.path.dirname(os.path.abspath(__file__))
subprocess.run([sys.executable, os.path.join(HERE, 'build.py')], check=True)
acc = os.environ['CLOUDFLARE_ACCOUNT_ID']; tok = os.environ.get('CLOUDFLARE_API_TOKEN', 'dummy')
out = subprocess.run(['curl', '-s', '-X', 'POST',
    f'https://api.cloudflare.com/client/v4/accounts/{acc}/pages/projects/windschatten/deployments',
    '-H', f'Authorization: Bearer {tok}', '-F', 'manifest={}', '-F', 'branch=main',
    '-F', f"_worker.js=@{os.path.join(HERE, 'dist', '_worker.js')};type=application/javascript+module"],
    capture_output=True, text=True).stdout
d = json.loads(out)
print('ok' if d.get('success') else 'FEHLER', (d.get('result') or {}).get('url'), d.get('errors'))
