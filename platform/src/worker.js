// Windschatten Plattform: API, Kalender-Feeds und App-Auslieferung in einem Cloudflare Worker.
// Daten in D1 (Binding DB). Die Oberfläche (APP_HTML) wird beim Build eingesetzt.

import { APP_HTML } from './app_html.js';
import { ICONS } from './icons.js';

const MANIFEST = { name: 'Windschatten Wien', short_name: 'Windschatten', start_url: '/wien', scope: '/', display: 'standalone',
  background_color: '#0C1116', theme_color: '#0C1116', lang: 'de-AT',
  icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }] };

const SW_JS = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => e.waitUntil((async () => {
  let items = [];
  try {
    const sub = await self.registration.pushManager.getSubscription();
    const r = await fetch('/api/push/pending', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub && sub.endpoint }) });
    items = (await r.json()).notices || [];
  } catch (err) {}
  if (!items.length) return self.registration.showNotification('Windschatten', { body: 'Bei einem deiner Termine hat sich etwas geändert.', icon: '/icon-192.png', data: { url: '/ich' } });
  for (const n of items) await self.registration.showNotification(n.title, { body: n.body, tag: n.session_id, icon: '/icon-192.png', data: { url: '/s/' + n.session_id } });
})()));
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/wien';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    for (const w of ws) if ('focus' in w) { if ('navigate' in w) w.navigate(url); return w.focus(); }
    return self.clients.openWindow(url);
  }));
});`;

const DOW = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const DOW_LONG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const SPORTS = ['lauf', 'rad', 'schwimmen', 'kraft', 'koppel', 'trail'];
const LIMITS = { name: 40, title: 60, meet: 100, text: 400, short: 60, group: 40 };

// ---------------------------------------------------------------- helpers
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra } });
const bad = (msg, status = 400) => json({ error: msg }, status);
const rid = (n = 10) => { const a = crypto.getRandomValues(new Uint8Array(n)); return [...a].map(b => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join(''); };
async function sha(s) { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join(''); }
const clip = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const clipText = (v, n) => String(v ?? '').replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, n);
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'));
const isTime = s => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const parseGroups = g => { try { const a = JSON.parse(g || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
const parseObj = g => { try { const a = JSON.parse(g || '{}'); return a && typeof a === 'object' ? a : {}; } catch { return {}; } };
function cleanGroups(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.map(x => clip(x, LIMITS.group)).filter(Boolean).slice(0, 4);
}

function todayIn(tz) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return p; // YYYY-MM-DD
}
function addDays(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function dowOf(iso) { return new Date(iso + 'T12:00:00Z').getUTCDay(); }
function fmtDate(iso) { const [y, m, d] = iso.split('-'); return `${d}.${m}.`; }

async function me(req, env) {
  const h = req.headers.get('Authorization') || '';
  const t = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!t || t.length < 20 || t.length > 100) return null;
  return env.DB.prepare('SELECT * FROM people WHERE token_hash = ?').bind(await sha(t)).first();
}
async function readBody(req) { try { const b = await req.json(); return b && typeof b === 'object' ? b : {}; } catch { return {}; } }

// ---------------------------------------------------------------- Hinweise und Web-Push
const NOTICE_TITLE = { abgesagt: 'Abgesagt', wieder: 'Findet doch statt', geaendert: 'Geändert' };
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uStr = str => b64u(new TextEncoder().encode(str));
let vapidKey = null;
async function vapidJWT(env, aud) {
  if (!vapidKey) {
    const { kty, crv, x, y, d } = JSON.parse(env.VAPID_PRIVATE_JWK);
    vapidKey = await crypto.subtle.importKey('jwk', { kty, crv, x, y, d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  }
  const head = b64uStr(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64uStr(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://windschatten.pages.dev' }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vapidKey, new TextEncoder().encode(head + '.' + claims));
  return head + '.' + claims + '.' + b64u(sig);
}
// Leerer Push ohne Inhalt: braucht keine Verschlüsselung, der Service Worker holt den Text über /api/push/pending.
async function pushPing(env, endpoint) {
  try {
    const r = await fetch(endpoint, { method: 'POST', headers: { TTL: '86400', Urgency: 'high', 'Content-Length': '0',
      Authorization: `vapid t=${await vapidJWT(env, new URL(endpoint).origin)}, k=${env.VAPID_PUBLIC}` } });
    if (r.status === 404 || r.status === 410) await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?').bind(endpoint).run();
    return r.status;
  } catch { return 0; }
}
function noticeBody(s) {
  return `${s.title}, ${DOW[dowOf(s.date)]} ${fmtDate(s.date)} ${s.time}` + (s.status === 'abgesagt' ? (s.off_note ? ` · ${s.off_note}` : '') : ` · ${s.meet}`);
}
// Alle, die zugesagt haben (außer exceptId), bekommen einen Hinweis und, wenn eingeschaltet, einen Push.
async function notify(env, ctx, s, kind, exceptId = '') {
  const { results } = await env.DB.prepare('SELECT person_id FROM commits WHERE session_id = ? AND person_id != ?').bind(s.id, exceptId).all();
  if (!results.length) return 0;
  const title = NOTICE_TITLE[kind], body = noticeBody(s);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM notices WHERE session_id = ? AND seen = 0").bind(s.id),
    ...results.map(r => env.DB.prepare('INSERT INTO notices (id, person_id, session_id, kind, title, body) VALUES (?,?,?,?,?,?)').bind(rid(12), r.person_id, s.id, kind, title, body)),
  ]);
  if (env.VAPID_PRIVATE_JWK && env.VAPID_PUBLIC) {
    const ids = results.map(r => r.person_id).slice(0, 90);
    const subs = await env.DB.prepare(`SELECT endpoint FROM push_subs WHERE person_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
    const work = Promise.all(subs.results.map(x => pushPing(env, x.endpoint)));
    if (ctx && ctx.waitUntil) ctx.waitUntil(work); else await work;
  }
  return results.length;
}
async function unseenNotices(env, pid) {
  const { results } = await env.DB.prepare(`SELECT id, session_id, kind, title, body, created_at FROM notices WHERE person_id = ? AND seen = 0
    AND created_at >= datetime('now', '-30 days') ORDER BY created_at DESC LIMIT 10`).bind(pid).all();
  return results;
}

// Serien-Termine für die nächsten Wochen anlegen, damit jeder Termin einen eigenen Link hat.
async function materialize(env, city, weeks = 8) {
  const c = await env.DB.prepare('SELECT tz FROM cities WHERE slug = ?').bind(city).first();
  if (!c) return;
  const today = todayIn(c.tz);
  const { results } = await env.DB.prepare("SELECT * FROM series WHERE city = ? AND status = 'aktiv'").bind(city).all();
  const stmts = [];
  for (const s of results) {
    let d = s.starts_on > today ? s.starts_on : today;
    d = addDays(d, (s.weekday - dowOf(d) + 7) % 7);
    for (let i = 0; i < weeks; i++, d = addDays(d, 7)) {
      if (d < s.starts_on) continue;
      stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO sessions (id, city, series_id, host_id, date, time, duration, title, sport, intensity, meet, long, short, groups, cost_note, price_cents)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(`${s.id}-${d.replace(/-/g, '')}`, city, s.id, s.host_id, d, s.time, s.duration,
        s.title, s.sport, s.intensity, s.meet, s.long, s.short, s.groups, s.cost_note, s.price_cents));
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
}

function sessionOut(s, counts, mine) {
  const groups = parseGroups(s.groups);
  const g = groups.length ? groups : ['alle zusammen'];
  const c = g.map((_, i) => (counts && counts[i]) || 0);
  return {
    id: s.id, city: s.city, series_id: s.series_id, host_id: s.host_id, host_name: s.host_name, date: s.date, time: s.time,
    duration: s.duration, title: s.title, sport: s.sport, intensity: s.intensity, meet: s.meet, long: s.long, short: s.short,
    groups: g, counts: c, total: c.reduce((a, b) => a + b, 0), note: s.note, cost_note: s.cost_note, status: s.status,
    off_note: s.off_note, attendance_done: !!s.attendance_done, guests: s.guests || 0, mine: mine == null ? null : mine,
  };
}

async function countsFor(env, ids) {
  const out = {};
  if (!ids.length) return out;
  const q = `SELECT session_id, grp, COUNT(*) n FROM commits WHERE session_id IN (${ids.map(() => '?').join(',')}) GROUP BY session_id, grp`;
  const { results } = await env.DB.prepare(q).bind(...ids).all();
  for (const r of results) { (out[r.session_id] ||= {})[r.grp] = r.n; }
  return out;
}
async function minesFor(env, ids, pid) {
  const out = {};
  if (!ids.length || !pid) return out;
  const q = `SELECT session_id, grp FROM commits WHERE person_id = ? AND session_id IN (${ids.map(() => '?').join(',')})`;
  const { results } = await env.DB.prepare(q).bind(pid, ...ids).all();
  for (const r of results) out[r.session_id] = r.grp;
  return out;
}

async function reliability(env, pid) {
  const r = await env.DB.prepare(`SELECT COUNT(*) n, SUM(CASE WHEN c.attended = 1 THEN 1 ELSE 0 END) came
    FROM commits c JOIN sessions s ON s.id = c.session_id WHERE c.person_id = ? AND s.attendance_done = 1 AND s.status = ''`).bind(pid).first();
  return { recorded: r?.n || 0, came: r?.came || 0 };
}

function sessionInput(b, base = {}) {
  const o = { ...base };
  if ('date' in b) { if (!isDate(b.date)) throw 'Datum fehlt oder ist ungültig.'; o.date = b.date; }
  if ('time' in b) { if (!isTime(b.time)) throw 'Uhrzeit fehlt oder ist ungültig.'; o.time = b.time; }
  if ('title' in b) { o.title = clip(b.title, LIMITS.title); if (!o.title) throw 'Titel fehlt.'; }
  if ('meet' in b) { o.meet = clip(b.meet, LIMITS.meet); if (!o.meet) throw 'Treffpunkt fehlt.'; }
  if ('sport' in b) o.sport = SPORTS.includes(b.sport) ? b.sport : 'lauf';
  if ('duration' in b) o.duration = Math.min(Math.max(parseInt(b.duration, 10) || 60, 15), 600);
  for (const k of ['intensity', 'long', 'short', 'cost_note']) if (k in b) o[k] = clip(b[k], LIMITS.short);
  if ('note' in b) o.note = clipText(b.note, LIMITS.text);
  if ('description' in b) o.description = clipText(b.description, LIMITS.text);
  if ('groups' in b) o.groups = JSON.stringify(cleanGroups(b.groups));
  return o;
}

// ---------------------------------------------------------------- calendar
const icsEsc = s => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
function fold(line) {
  const enc = new TextEncoder(); let out = [], cur = '', len = 0;
  for (const ch of line) { const l = enc.encode(ch).length; if (len + l > (out.length ? 74 : 75)) { out.push(cur); cur = ''; len = 0; } cur += ch; len += l; }
  out.push(cur); return out.join('\r\n ');
}
const VTZ = ['BEGIN:VTIMEZONE', 'TZID:Europe/Vienna', 'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'TZNAME:CEST',
  'DTSTART:19700329T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT', 'BEGIN:STANDARD', 'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100', 'TZNAME:CET', 'DTSTART:19701025T030000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD', 'END:VTIMEZONE'];
function dt(date, time, plusMin = 0) {
  const d = new Date(`${date}T${time}:00Z`); d.setUTCMinutes(d.getUTCMinutes() + plusMin);
  return d.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', 'T') + '00';
}
function vevent(s, origin) {
  const desc = [s.long && `Lang: ${s.long}`, s.short && `Kurz: ${s.short}`, s.intensity && `Intensität: ${s.intensity}`,
    parseGroups(s.groups).length ? 'Gruppen: ' + parseGroups(s.groups).join(' / ') : '', s.note, s.status === 'abgesagt' ? 'ABGESAGT ' + (s.off_note || '') : '',
    `${origin}/s/${s.id}`].filter(Boolean).join('\n');
  return ['BEGIN:VEVENT', `UID:${s.id}@windschatten`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
    `DTSTART;TZID=Europe/Vienna:${dt(s.date, s.time)}`, `DTEND;TZID=Europe/Vienna:${dt(s.date, s.time, s.duration || 60)}`,
    `SUMMARY:${icsEsc((s.status === 'abgesagt' ? 'ABGESAGT: ' : '') + s.title)}`, `LOCATION:${icsEsc(s.meet)}`,
    `DESCRIPTION:${icsEsc(desc)}`, `URL:${origin}/s/${s.id}`, s.status === 'abgesagt' ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED', 'END:VEVENT'];
}
function calendar(name, events) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Windschatten//Plattform//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsEsc(name)}`, 'X-WR-TIMEZONE:Europe/Vienna', 'REFRESH-INTERVAL;VALUE=DURATION:PT6H', ...VTZ, ...events.flat(), 'END:VCALENDAR'];
  return lines.map(fold).join('\r\n') + '\r\n';
}
const icsResponse = (body, name) => new Response(body, { headers: { 'Content-Type': 'text/calendar; charset=utf-8',
  'Content-Disposition': `inline; filename="${name}.ics"`, 'Cache-Control': 'public, max-age=900' } });

// ---------------------------------------------------------------- page meta for link previews
const escH = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function page(env, url) {
  let title = 'Windschatten', desc = 'Gemeinsam trainieren in Wien: fixe Serien und Einheiten unter der Woche, für alle, die auf ein Rennen hin trainieren.';
  const m = url.pathname.match(/^\/s\/([a-z0-9-]{4,40})$/);
  const ms = url.pathname.match(/^\/serie\/([a-z0-9]{4,20})$/);
  try {
    if (m) {
      const s = await env.DB.prepare('SELECT * FROM sessions WHERE id = ?').bind(m[1]).first();
      if (s) {
        const n = await env.DB.prepare('SELECT COUNT(*) n FROM commits WHERE session_id = ?').bind(s.id).first();
        title = `${s.status === 'abgesagt' ? 'Abgesagt: ' : ''}${s.title}, ${DOW[dowOf(s.date)]} ${fmtDate(s.date)} ${s.time}`;
        desc = [s.meet, s.long && (s.short ? `${s.long} oder ${s.short}` : s.long), s.intensity, n.n ? `${n.n} dabei` : 'Sag zu, wenn du mitkommst.'].filter(Boolean).join(' · ');
      }
    } else if (ms) {
      const s = await env.DB.prepare('SELECT * FROM series WHERE id = ?').bind(ms[1]).first();
      if (s) { title = `${s.title}, jeden ${DOW_LONG[s.weekday]} ${s.time}`; desc = [s.meet, s.long, s.intensity].filter(Boolean).join(' · '); }
    }
  } catch { /* fall back to defaults */ }
  const html = APP_HTML.replace('<!--meta-->', `<title>${escH(title)}</title>
<meta name="description" content="${escH(desc)}">
<meta property="og:title" content="${escH(title)}">
<meta property="og:description" content="${escH(desc)}">
<meta property="og:type" content="website">
<meta property="og:url" content="${escH(url.origin + url.pathname)}">`);
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Robots-Tag': 'noindex' } });
}

// ---------------------------------------------------------------- API
async function api(req, env, url, ctx) {
  const p = url.pathname.replace(/^\/api/, '');
  const M = req.method;
  let m;

  // identity
  if (p === '/me' && M === 'POST') {
    const b = await readBody(req); const name = clip(b.name, LIMITS.name);
    if (name.length < 2) return bad('Bitte gib deinen Namen ein, mindestens zwei Zeichen.');
    const token = rid(32), id = rid(8);
    await env.DB.prepare('INSERT INTO people (id, name, token_hash) VALUES (?,?,?)').bind(id, name, await sha(token)).run();
    return json({ id, name, token });
  }
  const who = await me(req, env);
  if (p === '/me' && M === 'GET') {
    if (!who) return bad('Nicht erkannt.', 401);
    const city = 'wien', today = todayIn('Europe/Vienna');
    const up = await env.DB.prepare(`SELECT s.*, c.grp FROM commits c JOIN sessions s ON s.id = c.session_id
      WHERE c.person_id = ? AND s.date >= ? ORDER BY s.date, s.time LIMIT 30`).bind(who.id, today).all();
    const hosted = await env.DB.prepare(`SELECT s.* FROM sessions s WHERE s.host_id = ? AND s.date >= ? ORDER BY s.date, s.time LIMIT 30`).bind(who.id, addDays(today, -21)).all();
    const ser = await env.DB.prepare('SELECT * FROM series WHERE host_id = ? ORDER BY weekday, time').bind(who.id).all();
    const ids = hosted.results.map(s => s.id).concat(up.results.map(s => s.id));
    const counts = await countsFor(env, ids);
    return json({
      person: personOut(who, true), reliability: await reliability(env, who.id), city,
      upcoming: up.results.map(s => sessionOut(s, counts[s.id], s.grp)),
      hosted: hosted.results.map(s => ({ ...sessionOut(s, counts[s.id], null), past: s.date < today })),
      series: ser.results.map(seriesOut), notices: await unseenNotices(env, who.id),
    });
  }
  if (p === '/me' && M === 'PATCH') {
    if (!who) return bad('Nicht erkannt.', 401);
    const b = await readBody(req), o = {};
    if ('name' in b) { o.name = clip(b.name, LIMITS.name); if (o.name.length < 2) return bad('Name zu kurz.'); }
    if ('bio' in b) o.bio = clipText(b.bio, 240);
    if ('goal_race' in b) o.goal_race = clip(b.goal_race, LIMITS.title);
    if ('goal_date' in b) { o.goal_date = b.goal_date && isDate(b.goal_date) ? b.goal_date : ''; }
    if ('levels' in b && b.levels && typeof b.levels === 'object') {
      const lv = {}; for (const k of ['lauf', 'rad', 'schwimmen', 'kraft']) lv[k] = clip(b.levels[k], LIMITS.group); o.levels = JSON.stringify(lv);
    }
    const keys = Object.keys(o); if (!keys.length) return json({ ok: true });
    await env.DB.prepare(`UPDATE people SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id = ?`).bind(...keys.map(k => o[k]), who.id).run();
    return json({ ok: true });
  }

  if (p === '/me' && M === 'DELETE') {
    if (!who) return bad('Nicht erkannt.', 401);
    const today = todayIn('Europe/Vienna');
    // Künftige eigene Termine: mit anderen Zusagen absagen und Bescheid geben, sonst löschen.
    const { results: hosted } = await env.DB.prepare("SELECT * FROM sessions WHERE host_id = ? AND date >= ? AND status = ''").bind(who.id, today).all();
    let cancelled = 0;
    for (const s of hosted) {
      const n = await env.DB.prepare('SELECT COUNT(*) n FROM commits WHERE session_id = ? AND person_id != ?').bind(s.id, who.id).first();
      if (n.n > 0) {
        const off = { ...s, status: 'abgesagt', off_note: 'Profil der Gastgeberin oder des Gastgebers gelöscht' };
        await env.DB.prepare('UPDATE sessions SET status = ?, off_note = ? WHERE id = ?').bind(off.status, off.off_note, s.id).run();
        await notify(env, ctx, off, 'abgesagt', who.id); cancelled++;
      } else {
        await env.DB.batch([env.DB.prepare('DELETE FROM commits WHERE session_id = ?').bind(s.id), env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(s.id)]);
      }
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE series SET status = 'beendet' WHERE host_id = ?").bind(who.id),
      env.DB.prepare('DELETE FROM commits WHERE person_id = ?').bind(who.id),
      env.DB.prepare('DELETE FROM push_subs WHERE person_id = ?').bind(who.id),
      env.DB.prepare('DELETE FROM notices WHERE person_id = ?').bind(who.id),
      env.DB.prepare(`UPDATE people SET name = 'Gelöschtes Profil', token_hash = ?, bio = '', levels = '{}', goal_race = '', goal_date = '' WHERE id = ?`).bind('deleted:' + who.id, who.id),
    ]);
    return json({ ok: true, cancelled });
  }
  if (p === '/notices/seen' && M === 'POST') {
    if (!who) return bad('Nicht erkannt.', 401);
    await env.DB.prepare('UPDATE notices SET seen = 1, pushed = 1 WHERE person_id = ?').bind(who.id).run();
    return json({ ok: true });
  }
  if (p === '/push/key' && M === 'GET') return json({ key: env.VAPID_PUBLIC || '' });
  if (p === '/push' && (M === 'POST' || M === 'DELETE')) {
    if (!who) return bad('Sag zuerst, wer du bist.', 401);
    const b = await readBody(req); const ep = String(b.endpoint || '');
    let host = ''; try { const u = new URL(ep); host = u.protocol === 'https:' ? u.hostname : ''; } catch {}
    if (!host || ep.length > 1000) return bad('Ungültiges Gerät.');
    if (M === 'DELETE') { await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ? AND person_id = ?').bind(ep, who.id).run(); return json({ ok: true }); }
    if (!PUSH_HOSTS.test(host)) return bad('Dieser Push-Dienst wird nicht unterstützt.');
    const k = b.keys || {};
    await env.DB.prepare(`INSERT INTO push_subs (endpoint, person_id, p256dh, auth) VALUES (?,?,?,?)
      ON CONFLICT(endpoint) DO UPDATE SET person_id = excluded.person_id, p256dh = excluded.p256dh, auth = excluded.auth`).bind(ep, who.id, clip(k.p256dh, 200), clip(k.auth, 100)).run();
    await env.DB.prepare(`DELETE FROM push_subs WHERE person_id = ? AND endpoint NOT IN (SELECT endpoint FROM push_subs WHERE person_id = ? ORDER BY created_at DESC LIMIT 10)`).bind(who.id, who.id).run();
    return json({ ok: true });
  }
  // Vom Service Worker nach einem leeren Push: der Endpunkt selbst weist das Gerät aus.
  if (p === '/push/pending' && M === 'POST') {
    const b = await readBody(req);
    const sub = await env.DB.prepare('SELECT person_id FROM push_subs WHERE endpoint = ?').bind(String(b.endpoint || '')).first();
    if (!sub) return json({ notices: [] });
    const { results } = await env.DB.prepare(`SELECT id, session_id, title, body FROM notices WHERE person_id = ? AND pushed = 0 AND seen = 0
      AND created_at >= datetime('now', '-2 days') ORDER BY created_at DESC LIMIT 3`).bind(sub.person_id).all();
    if (results.length) await env.DB.prepare(`UPDATE notices SET pushed = 1 WHERE id IN (${results.map(() => '?').join(',')})`).bind(...results.map(r => r.id)).run();
    return json({ notices: results });
  }

  // city board
  if ((m = p.match(/^\/city\/([a-z-]{2,30})$/)) && M === 'GET') {
    const city = await env.DB.prepare('SELECT * FROM cities WHERE slug = ?').bind(m[1]).first();
    if (!city) return bad('Diese Stadt gibt es noch nicht.', 404);
    await materialize(env, city.slug);
    const today = todayIn(city.tz);
    const ser = await env.DB.prepare(`SELECT se.*, p.name host_name FROM series se JOIN people p ON p.id = se.host_id
      WHERE se.city = ? AND se.status = 'aktiv' ORDER BY se.weekday = 0, se.weekday, se.time`).bind(city.slug).all();
    const ses = await env.DB.prepare(`SELECT s.*, p.name host_name FROM sessions s JOIN people p ON p.id = s.host_id
      WHERE s.city = ? AND s.date >= ? AND s.date <= ? ORDER BY s.date, s.time`).bind(city.slug, today, addDays(today, 27)).all();
    const ids = ses.results.map(s => s.id);
    const [counts, mine] = await Promise.all([countsFor(env, ids), minesFor(env, ids, who?.id)]);
    const people = await env.DB.prepare('SELECT COUNT(DISTINCT c.person_id) n FROM commits c JOIN sessions s ON s.id = c.session_id WHERE s.city = ? AND s.date >= ?').bind(city.slug, addDays(today, -56)).first();
    return json({ city: { slug: city.slug, name: city.name }, today, series: ser.results.map(seriesOut),
      sessions: ses.results.map(s => sessionOut(s, counts[s.id], who ? (s.id in mine ? mine[s.id] : null) : null)),
      active_people: people?.n || 0, me: who ? personOut(who, true) : null, notices: who ? await unseenNotices(env, who.id) : [] });
  }

  // series
  if (p === '/series' && M === 'POST') {
    if (!who) return bad('Sag zuerst, wer du bist.', 401);
    const b = await readBody(req);
    let o; try { o = sessionInput(b); } catch (e) { return bad(e); }
    const weekday = parseInt(b.weekday, 10);
    if (!(weekday >= 0 && weekday <= 6)) return bad('Wochentag fehlt.');
    if (!o.title || !o.meet || !o.time) return bad('Titel, Uhrzeit und Treffpunkt sind nötig.');
    const n = await env.DB.prepare("SELECT COUNT(*) n FROM series WHERE host_id = ? AND status = 'aktiv'").bind(who.id).first();
    if (n.n >= 5) return bad('Mehr als fünf aktive Serien pro Person gehen nicht.');
    const id = rid(8), today = todayIn('Europe/Vienna');
    const starts = b.starts_on && isDate(b.starts_on) && b.starts_on >= today ? b.starts_on : today;
    await env.DB.prepare(`INSERT INTO series (id, city, host_id, title, sport, weekday, time, duration, starts_on, meet, intensity, long, short, groups, description, cost_note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, 'wien', who.id, o.title, o.sport || 'lauf', weekday, o.time, o.duration || 90, starts, o.meet,
      o.intensity || '', o.long || '', o.short || '', o.groups || '[]', o.description || '', o.cost_note || '').run();
    await materialize(env, 'wien');
    return json({ id });
  }
  if ((m = p.match(/^\/series\/([a-z0-9]{4,20})$/))) {
    const s = await env.DB.prepare('SELECT se.*, p.name host_name FROM series se JOIN people p ON p.id = se.host_id WHERE se.id = ?').bind(m[1]).first();
    if (!s) return bad('Diese Serie gibt es nicht.', 404);
    if (M === 'GET') {
      await materialize(env, s.city);
      const today = todayIn('Europe/Vienna');
      const ses = await env.DB.prepare('SELECT s.*, ? host_name FROM sessions s WHERE series_id = ? AND date >= ? ORDER BY date LIMIT 8').bind(s.host_name, s.id, today).all();
      const past = await env.DB.prepare(`SELECT s.date, s.status, (SELECT COUNT(*) FROM commits c WHERE c.session_id = s.id AND (s.attendance_done = 0 OR c.attended = 1)) + s.guests n
        FROM sessions s WHERE series_id = ? AND date < ? ORDER BY date DESC LIMIT 12`).bind(s.id, today).all();
      const ids = ses.results.map(x => x.id);
      const [counts, mine] = await Promise.all([countsFor(env, ids), minesFor(env, ids, who?.id)]);
      return json({ series: seriesOut(s), sessions: ses.results.map(x => sessionOut(x, counts[x.id], who ? (x.id in mine ? mine[x.id] : null) : null)),
        history: past.results, is_host: !!who && who.id === s.host_id });
    }
    if (M === 'PATCH') {
      if (!who || who.id !== s.host_id) return bad('Nur die Gastgeberin oder der Gastgeber kann das ändern.', 403);
      const b = await readBody(req); let o; try { o = sessionInput(b); } catch (e) { return bad(e); }
      delete o.date; delete o.note;
      if ('status' in b) o.status = b.status === 'pausiert' ? 'pausiert' : 'aktiv';
      const keys = Object.keys(o); if (!keys.length) return json({ ok: true });
      await env.DB.prepare(`UPDATE series SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id = ?`).bind(...keys.map(k => o[k]), s.id).run();
      // künftige, noch leere Termine an die neuen Werte anpassen
      const today = todayIn('Europe/Vienna');
      const carry = keys.filter(k => ['title', 'sport', 'time', 'duration', 'meet', 'intensity', 'long', 'short', 'groups', 'cost_note'].includes(k));
      if (carry.length) await env.DB.prepare(`UPDATE sessions SET ${carry.map(k => k + ' = ?').join(', ')} WHERE series_id = ? AND date >= ?
        AND NOT EXISTS (SELECT 1 FROM commits c WHERE c.session_id = sessions.id)`).bind(...carry.map(k => o[k]), s.id, today).run();
      if (o.status === 'pausiert') await env.DB.prepare(`DELETE FROM sessions WHERE series_id = ? AND date >= ? AND NOT EXISTS (SELECT 1 FROM commits c WHERE c.session_id = sessions.id)`).bind(s.id, today).run();
      return json({ ok: true });
    }
  }

  // sessions
  if (p === '/s' && M === 'POST') {
    if (!who) return bad('Sag zuerst, wer du bist.', 401);
    const b = await readBody(req); let o; try { o = sessionInput(b); } catch (e) { return bad(e); }
    if (!o.date || !o.time || !o.title || !o.meet) return bad('Datum, Uhrzeit, Titel und Treffpunkt sind nötig.');
    const today = todayIn('Europe/Vienna');
    if (o.date < today) return bad('Das Datum liegt in der Vergangenheit.');
    if (o.date > addDays(today, 120)) return bad('Höchstens vier Monate im Voraus.');
    const n = await env.DB.prepare('SELECT COUNT(*) n FROM sessions WHERE host_id = ? AND created_at > datetime(\'now\', \'-1 day\')').bind(who.id).first();
    if (n.n >= 15) return bad('Für heute sind es genug neue Termine.');
    const id = rid(8);
    await env.DB.prepare(`INSERT INTO sessions (id, city, host_id, date, time, duration, title, sport, intensity, meet, long, short, groups, note, cost_note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, 'wien', who.id, o.date, o.time, o.duration || 60, o.title, o.sport || 'lauf', o.intensity || '', o.meet,
      o.long || '', o.short || '', o.groups || '[]', o.note || '', o.cost_note || '').run();
    // Wer anbietet, ist dabei.
    await env.DB.prepare('INSERT OR IGNORE INTO commits (session_id, person_id, grp) VALUES (?,?,0)').bind(id, who.id).run();
    return json({ id });
  }
  if ((m = p.match(/^\/s\/([a-z0-9-]{4,40})(\/commit|\/attendance)?$/))) {
    const s = await env.DB.prepare('SELECT s.*, p.name host_name FROM sessions s JOIN people p ON p.id = s.host_id WHERE s.id = ?').bind(m[1]).first();
    if (!s) return bad('Diesen Termin gibt es nicht.', 404);
    const sub = m[2] || '';
    const isHost = !!who && who.id === s.host_id;
    const today = todayIn('Europe/Vienna');
    if (!sub && M === 'GET') {
      const { results } = await env.DB.prepare(`SELECT c.person_id, c.grp, c.attended, p.name FROM commits c JOIN people p ON p.id = c.person_id
        WHERE c.session_id = ? ORDER BY c.grp, c.created_at`).bind(s.id).all();
      const counts = {}; let mine = null;
      for (const r of results) { counts[r.grp] = (counts[r.grp] || 0) + 1; if (who && r.person_id === who.id) mine = r.grp; }
      let series = null;
      if (s.series_id) { const se = await env.DB.prepare('SELECT id, title, weekday, time FROM series WHERE id = ?').bind(s.series_id).first(); series = se; }
      return json({ session: sessionOut(s, counts, mine), people: results.map(r => ({ id: r.person_id, name: r.name, grp: r.grp, attended: isHost ? r.attended : undefined })),
        series, is_host: isHost, past: s.date < today, me: who ? personOut(who, true) : null });
    }
    if (sub === '/commit') {
      if (!who) return bad('Sag zuerst, wer du bist.', 401);
      if (M === 'DELETE') { await env.DB.prepare('DELETE FROM commits WHERE session_id = ? AND person_id = ?').bind(s.id, who.id).run(); return json({ ok: true }); }
      if (M === 'POST') {
        if (s.status === 'abgesagt') return bad('Dieser Termin ist abgesagt.');
        if (s.date < today) return bad('Dieser Termin ist schon vorbei.');
        const b = await readBody(req); const g = parseGroups(s.groups); const grp = Math.min(Math.max(parseInt(b.grp, 10) || 0, 0), Math.max(g.length - 1, 0));
        await env.DB.prepare(`INSERT INTO commits (session_id, person_id, grp) VALUES (?,?,?)
          ON CONFLICT(session_id, person_id) DO UPDATE SET grp = excluded.grp`).bind(s.id, who.id, grp).run();
        return json({ ok: true });
      }
    }
    if (sub === '/attendance' && M === 'POST') {
      if (!isHost) return bad('Nur wer den Termin führt, kann Anwesenheit eintragen.', 403);
      if (s.date > today) return bad('Anwesenheit geht erst am Tag des Termins.');
      const b = await readBody(req); const present = new Set(Array.isArray(b.present) ? b.present.map(String) : []);
      const guests = Math.min(Math.max(parseInt(b.guests, 10) || 0, 0), 200);
      const { results } = await env.DB.prepare('SELECT person_id FROM commits WHERE session_id = ?').bind(s.id).all();
      const stmts = results.map(r => env.DB.prepare('UPDATE commits SET attended = ? WHERE session_id = ? AND person_id = ?').bind(present.has(r.person_id) ? 1 : 0, s.id, r.person_id));
      stmts.push(env.DB.prepare('UPDATE sessions SET attendance_done = 1, guests = ? WHERE id = ?').bind(guests, s.id));
      await env.DB.batch(stmts);
      return json({ ok: true });
    }
    if (!sub && M === 'PATCH') {
      if (!isHost) return bad('Nur wer den Termin führt, kann ihn ändern.', 403);
      const b = await readBody(req); let o; try { o = sessionInput(b); } catch (e) { return bad(e); }
      if ('status' in b) { o.status = b.status === 'abgesagt' ? 'abgesagt' : ''; o.off_note = o.status ? clip(b.off_note, LIMITS.short) : ''; }
      const keys = Object.keys(o); if (!keys.length) return json({ ok: true });
      await env.DB.prepare(`UPDATE sessions SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id = ?`).bind(...keys.map(k => o[k]), s.id).run();
      const next = { ...s, ...o };
      let kind = '';
      if (next.status === 'abgesagt' && s.status !== 'abgesagt') kind = 'abgesagt';
      else if (next.status === '' && s.status === 'abgesagt') kind = 'wieder';
      else if (next.status === '' && (next.date !== s.date || next.time !== s.time || next.meet !== s.meet)) kind = 'geaendert';
      const notified = kind && next.date >= today ? await notify(env, ctx, next, kind, who.id) : 0;
      return json({ ok: true, notified });
    }
    if (!sub && M === 'DELETE') {
      if (!isHost) return bad('Nur wer den Termin führt, kann ihn löschen.', 403);
      if (s.series_id) return bad('Termine einer Serie werden abgesagt, nicht gelöscht.');
      const n = await env.DB.prepare('SELECT COUNT(*) n FROM commits WHERE session_id = ? AND person_id != ?').bind(s.id, who.id).first();
      if (n.n > 0) return bad('Es haben schon andere zugesagt. Sag den Termin ab, statt ihn zu löschen.');
      await env.DB.batch([env.DB.prepare('DELETE FROM commits WHERE session_id = ?').bind(s.id), env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(s.id)]);
      return json({ ok: true });
    }
  }

  // public profile
  if ((m = p.match(/^\/p\/([a-z0-9]{4,20})$/)) && M === 'GET') {
    const person = await env.DB.prepare('SELECT * FROM people WHERE id = ?').bind(m[1]).first();
    if (!person || person.token_hash.startsWith('deleted:')) return bad('Dieses Profil gibt es nicht mehr.', 404);
    const today = todayIn('Europe/Vienna');
    const up = await env.DB.prepare(`SELECT s.*, c.grp FROM commits c JOIN sessions s ON s.id = c.session_id WHERE c.person_id = ? AND s.date >= ? AND s.status = '' ORDER BY s.date, s.time LIMIT 8`).bind(person.id, today).all();
    const hosts = await env.DB.prepare("SELECT * FROM series WHERE host_id = ? AND status = 'aktiv'").bind(person.id).all();
    const ids = up.results.map(s => s.id); const counts = await countsFor(env, ids);
    return json({ person: personOut(person, false), reliability: await reliability(env, person.id),
      upcoming: up.results.map(s => sessionOut(s, counts[s.id], s.grp)), series: hosts.results.map(seriesOut), is_me: !!who && who.id === person.id });
  }

  return bad('Unbekannte Anfrage.', 404);
}

function personOut(p, own) {
  return { id: p.id, name: p.name, bio: p.bio, levels: parseObj(p.levels), goal_race: p.goal_race, goal_date: p.goal_date, ...(own ? { own: true } : {}) };
}
function seriesOut(s) {
  const g = parseGroups(s.groups);
  return { id: s.id, city: s.city, host_id: s.host_id, host_name: s.host_name, title: s.title, sport: s.sport, weekday: s.weekday, time: s.time,
    duration: s.duration, starts_on: s.starts_on, meet: s.meet, intensity: s.intensity, long: s.long, short: s.short, groups: g.length ? g : ['alle zusammen'],
    description: s.description, cost_note: s.cost_note, status: s.status };
}

// ---------------------------------------------------------------- router
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname;
    try {
      if (path.startsWith('/api/')) {
        if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method)) return bad('Methode nicht erlaubt.', 405);
        if (req.method !== 'GET') {
          const o = req.headers.get('Origin');
          if (o && o !== url.origin) return bad('Fremde Herkunft.', 403);
        }
        return await api(req, env, url, ctx);
      }
      let m;
      if ((m = path.match(/^\/s\/([a-z0-9-]{4,40})\.ics$/))) {
        const s = await env.DB.prepare('SELECT * FROM sessions WHERE id = ?').bind(m[1]).first();
        if (!s) return new Response('Nicht gefunden', { status: 404 });
        return icsResponse(calendar('Windschatten', [vevent(s, url.origin)]), 'windschatten-' + s.date);
      }
      if ((m = path.match(/^\/serie\/([a-z0-9]{4,20})\.ics$/))) {
        const se = await env.DB.prepare('SELECT * FROM series WHERE id = ?').bind(m[1]).first();
        if (!se) return new Response('Nicht gefunden', { status: 404 });
        await materialize(env, se.city, 12);
        const today = todayIn('Europe/Vienna');
        const { results } = await env.DB.prepare('SELECT * FROM sessions WHERE series_id = ? AND date >= ? ORDER BY date').bind(se.id, addDays(today, -28)).all();
        return icsResponse(calendar(`Windschatten · ${se.title}`, results.map(s => vevent(s, url.origin))), 'windschatten-' + se.id);
      }
      if ((m = path.match(/^\/p\/([a-z0-9]{4,20})\/termine\.ics$/))) {
        const today = todayIn('Europe/Vienna');
        const { results } = await env.DB.prepare(`SELECT s.* FROM commits c JOIN sessions s ON s.id = c.session_id WHERE c.person_id = ? AND s.date >= ? ORDER BY s.date`).bind(m[1], addDays(today, -28)).all();
        return icsResponse(calendar('Windschatten · meine Zusagen', results.map(s => vevent(s, url.origin))), 'windschatten-zusagen');
      }
      if (path === '/') return Response.redirect(url.origin + '/wien', 302);
      if (path === '/sw.js') return new Response(SW_JS, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' } });
      if (path === '/manifest.webmanifest') return new Response(JSON.stringify(MANIFEST), { headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'public, max-age=3600' } });
      if ((m = path.match(/^\/icon-(180|192|512)\.png$/))) {
        const bin = Uint8Array.from(atob(ICONS[m[1]]), c => c.charCodeAt(0));
        return new Response(bin, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' } });
      }
      if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain' } });
      if (/^\/(wien|s\/[a-z0-9-]{4,40}|serie\/[a-z0-9]{4,20}|p\/[a-z0-9]{4,20}|ich|neu|neue-serie|geraet)$/.test(path)) return page(env, url);
      return Response.redirect(url.origin + '/wien', 302);
    } catch (e) {
      return path.startsWith('/api/') ? bad('Da ist etwas schiefgegangen. Probier es nochmal.', 500) : new Response('Fehler', { status: 500 });
    }
  },
};
