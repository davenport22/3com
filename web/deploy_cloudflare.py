"""Deploy web/index.html and the calendar file to Cloudflare Pages (project windschatten-wien).

    CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... python3 web/deploy_cloudflare.py

The site ships as a Pages _worker.js that serves both files. That needs only the API token,
no asset-upload token, so it also works behind proxies that rewrite the Authorization header.
"""
import json, os, subprocess, tempfile
HERE = os.path.dirname(os.path.abspath(__file__))
html = open(os.path.join(HERE, 'index.html')).read()
ics = open(os.path.join(HERE, 'windschatten-samstag.ics'), newline='').read()
worker = f"""const HTML={json.dumps(html)};
const ICS={json.dumps(ics)};
const base={{'X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin'}};
export default {{
  async fetch(req) {{
    const p = new URL(req.url).pathname;
    if (p === '/windschatten-samstag.ics') return new Response(ICS, {{headers: {{...base, 'Content-Type':'text/calendar; charset=utf-8', 'Content-Disposition':'attachment; filename="windschatten-samstag.ics"', 'Cache-Control':'public, max-age=300'}}}});
    if (p === '/' || p === '/index.html') return new Response(HTML, {{headers: {{...base, 'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'public, max-age=300'}}}});
    return Response.redirect(new URL('/', req.url).toString(), 302);
  }}
}};
"""
acc = os.environ['CLOUDFLARE_ACCOUNT_ID']; tok = os.environ.get('CLOUDFLARE_API_TOKEN', 'dummy')
with tempfile.NamedTemporaryFile('w', suffix='.js', delete=False) as f:
    f.write(worker); path = f.name
out = subprocess.run(['curl', '-s', '-X', 'POST',
    f'https://api.cloudflare.com/client/v4/accounts/{acc}/pages/projects/windschatten-wien/deployments',
    '-H', f'Authorization: Bearer {tok}', '-F', 'manifest={}', '-F', 'branch=main',
    '-F', f'_worker.js=@{path};type=application/javascript+module'], capture_output=True, text=True).stdout
d = json.loads(out)
print('ok' if d.get('success') else 'FEHLER', (d.get('result') or {}).get('url'), d.get('errors'))
