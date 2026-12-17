/* GeezerGeek Pilot — shared airstrip checks, v2.1 (17-Dec-2026, Wayne). v2.1: Roberto Carlos Arce Félix's corrections
 * (airports.robrc.net, applied by afac.js) get a credit note; our corrections compare with AFAC as published (afacOriginal).
 * v2.0 (16-Dec-2026). Copy unchanged into each app that uses it
 * (Mexican Airstrips, Planning Emergency Airstrips); its data comes from Mexican Airstrips' site only.
 *
 * v2.0: red / yellow flags from the weekly bulk checks (data/mx-airstrip-checks.json, built by
 * tools/checks/build_checks.py in .github/workflows/airstrip-checks.yml) and fixes sent from the apps' "Send fix"
 * pop-up for Wayne's review (netlify/functions/fixes.js); reviewed corrections = data/corrections.json plus the fixes
 * Wayne approved (fixes?op=corrections), merged here. v1.x: OurAirports points only, email for fixes.
 *
 * Levels (thresholds here, not in the data, so they can be tuned without a rebuild):
 *   red    — probably wrong, Preview before relying on it: AFAC's point in the sea or outside Mexico, AFAC's elevation
 *            more than 500 m off the terrain model, OurAirports more than 1 km away (unless an OpenStreetMap runway
 *            sits on AFAC's point), an impossible length, or AFAC changed since a correction
 *   yellow — worth a look: OurAirports 350 m to 1 km away (same exception), the nearest OpenStreetMap runway more than
 *            300 m from AFAC's point, elevation 150–500 m off
 *   est    — no OpenStreetMap runway and no correction: the runway is drawn from AFAC's numbers (shown grey, not a flag)
 *   none   — corrected (reviewed), or the pilot placed the ends: flags no longer apply to the drawn runway
 *
 * API (window.GGP_CHECKS):
 *   load(base)               -> Promise; base = Mexican Airstrips' site root ('/' inside it)
 *   ready, VERSION, T (thresholds)
 *   correction(rec)          -> null | { entry, state: 'apply' | 'afac-changed' }
 *   ends(rec)                -> the corrected runway ends while the correction applies, else null
 *   oa(rec)                  -> null | { ident, m }
 *   severity(rec, opt)       -> { level: 'red'|'yellow'|'', est: bool, reasons: [{ level, html }] }  opt: { es, source }
 *                               source: 'pilot' | 'correction' | 'osm' | 'starter' | '' (unknown, e.g. a list row)
 *   notes(rec, opt)          -> [{ cls: 'ok'|'info'|'yellow'|'red', html, key }] for the app's boxes
 *   submit(rec, ends, form)  -> Promise<{ ok, id?, error? }>  form: { how, note, name, app }
 * NOT FOR NAVIGATION. */
(function(){
  'use strict';
  const VERSION = '2.1';
  const T = { oaRed: 1000, oaYel: 350, osmYel: 300, osmOnPoint: 150, elRed: 500, elYel: 150, lenMin: 150, lenMax: 4500 };
  let COR = null, CHK = null, BASE = '';
  const S = { ready: false, VERSION, T };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const key = r => String((r && r.file) || '').trim().replace(/[-\s]+/g, ' ').toUpperCase();
  const R = 6371008.8, rad = d => d * Math.PI / 180;
  const dist = (a, b) => { const [la1, lo1, la2, lo2] = [a[0], a[1], b[0], b[1]].map(rad); const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2; return 2 * R * Math.asin(Math.min(1, Math.sqrt(h))); };
  const fmtD = (iso, es) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); if (!m) return iso || ''; const M = es ? ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'] : ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']; return `${m[3]}-${M[+m[2] - 1]}-${m[1]}`; };
  const nums = a => (a || []).map(x => parseInt(x, 10)).filter(n => n >= 1 && n <= 36).sort((x, y) => x - y).join('/');
  const m10 = v => (Math.round(v / 10) * 10).toLocaleString('en-US');

  S.load = function(base){
    BASE = base || '';
    const j = u => fetch(u, { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).catch(() => null);
    return Promise.all([
      j(BASE + 'data/corrections.json'), j(BASE + '.netlify/functions/fixes?op=corrections'), j(BASE + 'data/mx-airstrip-checks.json'),
    ]).then(([c, a, k]) => {
      COR = {}; [c, a].forEach(x => (x && x.entries || []).forEach(e => { COR[key(e)] = e; }));   // approved fixes win over the file
      CHK = (k && k.rows) || {}; S.built = k && k.built;
      S.ready = true; return S;
    });
  };

  // v2.1: netlify/functions/afac.js applies Roberto Carlos Arce Félix's corrections (airports.robrc.net) and keeps AFAC's
  // published values in rec.robrc.before; this gives the record as AFAC published it
  S.afacOriginal = rec => rec && rec.robrc && rec.robrc.before ? Object.assign({}, rec, rec.robrc.before) : rec;
  S.correction = function(rec){
    if (!COR || !rec) return null;
    const e = COR[key(rec)]; if (!e) return null;
    const b = e.afac_before || {}, o = S.afacOriginal(rec);   // v2.1: compared with AFAC as published, before Roberto's corrections
    const same = o.lat != null && b.lat != null && dist([o.lat, o.lon], [b.lat, b.lon]) < 2
      && nums(o.rwy) === nums(b.rwy) && (b.len_m == null || o.len_m === b.len_m);
    return { entry: e, state: same ? 'apply' : 'afac-changed' };
  };
  S.ends = function(rec){ const c = S.correction(rec); return c && c.state === 'apply' && Array.isArray(c.entry.runway_ends) && c.entry.runway_ends.length === 2 ? c.entry.runway_ends.map(p => p.slice()) : null; };
  const row = rec => (CHK && rec && (CHK[key(rec)] || CHK[rec.file])) || null;
  S.oa = function(rec){ const k = row(rec); return k && k.oa ? { m: k.oa[0], ident: k.oa[1] } : null; };

  S.severity = function(rec, opt){
    opt = opt || {}; const es = !!opt.es, L = (en, sp) => es ? sp : en, out = { level: '', est: false, reasons: [] };
    if (!rec || rec.icao) return out;
    const c = S.correction(rec), k = row(rec) || {};
    const add = (level, html) => { out.reasons.push({ level, html }); if (level === 'red' || (level === 'yellow' && out.level !== 'red')) out.level = level; };
    if (c && c.state === 'afac-changed') add('red', L(`AFAC's figures changed after GeezerGeek Pilot's correction of ${esc(fmtD(c.entry.date, es))}; the correction is no longer applied.`, `Las cifras de la AFAC cambiaron después de la corrección de GeezerGeek Pilot del ${esc(fmtD(c.entry.date, es))}; ya no se aplica.`));
    const fixed = (c && c.state === 'apply') || opt.source === 'pilot';
    if (fixed) return out;   // the drawn runway is a reviewed correction or the pilot's own: AFAC's flags no longer apply to it
    const onPoint = k.osm && k.osm[0] <= T.osmOnPoint;   // an OpenStreetMap runway on AFAC's point backs AFAC's position
    if (k.nopos) add('red', L('AFAC gives no usable position.', 'La AFAC no da una posición utilizable.'));
    if (k.out) add('red', L("AFAC's point is outside Mexico (a mistyped coordinate).", 'El punto de la AFAC queda fuera de México (coordenada mal capturada).'));
    if (k.sea) add('red', L("AFAC's point is in the sea.", 'El punto de la AFAC está en el mar.'));
    if (k.el){ const d = Math.abs(k.el[0] - k.el[1]);
      if (d > T.elYel) add(d > T.elRed ? 'red' : 'yellow', L(`AFAC's elevation (${k.el[0].toLocaleString('en-US')} m) is ${m10(d)} m off the terrain model at its point (${k.el[1].toLocaleString('en-US')} m): the elevation or the position is wrong.`, `La elevación de la AFAC (${k.el[0].toLocaleString('en-US')} m) difiere ${m10(d)} m del modelo de terreno en su punto (${k.el[1].toLocaleString('en-US')} m): la elevación o la posición está mal.`)); }
    if (k.oa && k.oa[0] > T.oaYel && !onPoint) add(k.oa[0] > T.oaRed ? 'red' : 'yellow', L(`OurAirports (${esc(k.oa[1])}) puts the airstrip ${m10(k.oa[0])} m from AFAC's point.`, `OurAirports (${esc(k.oa[1])}) ubica la pista a ${m10(k.oa[0])} m del punto de la AFAC.`));
    if (k.osm && k.osm[0] > T.osmYel) add('yellow', L(`The nearest OpenStreetMap runway is ${m10(k.osm[0])} m from AFAC's point; it may be another airstrip.`, `La pista de OpenStreetMap más cercana está a ${m10(k.osm[0])} m del punto de la AFAC; puede ser otra pista.`));
    if (rec.len_m != null && (rec.len_m < T.lenMin || rec.len_m > T.lenMax)) add('red', L(`AFAC's runway length (${rec.len_m.toLocaleString('en-US')} m) is implausible.`, `La longitud de pista de la AFAC (${rec.len_m.toLocaleString('en-US')} m) no es creíble.`));
    if (!k.osm && opt.source !== 'osm'){ out.est = true;
      out.reasons.push({ level: 'est', html: L("No OpenStreetMap runway: the runway's position and heading are estimated from AFAC's figures, whose runway numbers are often 10° or more off (about 1 in 5 airstrips checked).", 'Sin pista en OpenStreetMap: la posición y el rumbo de la pista se estiman con las cifras de la AFAC, cuyos números de pista a menudo difieren 10° o más (cerca de 1 de cada 5 pistas revisadas).') }); }
    return out;
  };

  S.notes = function(rec, opt){
    opt = opt || {}; const es = !!opt.es, L = (en, sp) => es ? sp : en, out = [];
    if (!rec || rec.icao) return out;
    if (rec.robrc && rec.robrc.before){
      const b = rec.robrc.before, parts = [], n = v => Number(v).toLocaleString('en-US');
      if ('lat' in b) parts.push(L(`position moved ${rec.robrc.dist_m != null ? (rec.robrc.dist_m >= 1000 ? n(Math.round(rec.robrc.dist_m / 100) / 10) + ' km' : n(rec.robrc.dist_m) + ' m') : ''}`, `posición movida ${rec.robrc.dist_m != null ? (rec.robrc.dist_m >= 1000 ? n(Math.round(rec.robrc.dist_m / 100) / 10) + ' km' : n(rec.robrc.dist_m) + ' m') : ''}`).trim());
      if ('elev_m' in b) parts.push(L(`elevation ${n(b.elev_m)} → ${n(rec.elev_m)} m`, `elevación ${n(b.elev_m)} → ${n(rec.elev_m)} m`));
      if ('len_m' in b) parts.push(L(`runway length ${n(b.len_m)} → ${n(rec.len_m)} m`, `longitud de pista ${n(b.len_m)} → ${n(rec.len_m)} m`));
      if ('rwy' in b) parts.push(L(`runway numbers ${esc((b.rwy || []).join('/'))} → ${esc((rec.rwy || []).join('/'))}`, `números de pista ${esc((b.rwy || []).join('/'))} → ${esc((rec.rwy || []).join('/'))}`));
      if ('des' in b) parts.push(L(`designator ${esc(b.des || '(none)')} → ${esc(rec.des)}`, `designador ${esc(b.des || '(ninguno)')} → ${esc(rec.des)}`));
      out.push({ key: 'robrc', cls: 'ok', html: L('<b>Corrected by <a href="https://airports.robrc.net/" target="_blank" rel="noopener">airports.robrc.net</a></b> (Roberto Carlos Arce Félix): ', '<b>Corregido por <a href="https://airports.robrc.net/" target="_blank" rel="noopener">airports.robrc.net</a></b> (Roberto Carlos Arce Félix): ')
        + parts.join('; ') + L('. AFAC\'s own figures were wrong here.', '. Las cifras de la AFAC estaban mal aquí.') });
    }
    const c = S.correction(rec);
    if (c && c.state === 'apply'){
      const e = c.entry;
      out.push({ key: 'cor', cls: opt.source === 'pilot' ? 'info' : 'ok',
        html: (opt.source === 'pilot' ? L('A reviewed correction exists for this airstrip, but the runway ends you placed are used. ', 'Hay una corrección revisada para esta pista, pero se usan los extremos que tú colocaste. ') : L('<b>Corrected runway</b> (GeezerGeek Pilot, reviewed ', '<b>Pista corregida</b> (GeezerGeek Pilot, revisada el ') + esc(fmtD(e.date, es)) + '): ')
          + esc(es ? (e.summary_es || e.summary_en || '') : (e.summary_en || '')) + (e.basis ? L(' Basis: ', ' Sustento: ') + esc(e.basis) + '.' : '') });
    }
    const sv = S.severity(rec, opt);
    if (sv.level) out.push({ key: 'lvl', cls: sv.level, html: (sv.level === 'red' ? L('<b>Red flag — probably wrong.</b> ', '<b>Bandera roja — probablemente mal.</b> ') : L('<b>Yellow flag — worth a look.</b> ', '<b>Bandera amarilla — vale la pena revisar.</b> '))
      + sv.reasons.filter(r => r.level !== 'est').map(r => r.html).join(' ') + L(' Check the runway on the satellite view and place it there if it\'s off.', ' Revisa la pista en la vista de satélite y colócala ahí si no coincide.') });
    const est = sv.reasons.find(r => r.level === 'est');
    if (est && opt.source === 'starter') out.push({ key: 'est', cls: 'info', html: '<b>' + L('Estimated runway.', 'Pista estimada.') + '</b> ' + est.html });
    return out;
  };

  S.submit = function(rec, ends, form){
    form = form || {};
    const body = { file: rec.file, des: rec.des || '', name: rec.name || '', afac: { lat: rec.lat, lon: rec.lon, rwy: rec.rwy || [], len_m: rec.len_m ?? null },
      ends: ends.map(p => [+(+p[0]).toFixed(6), +(+p[1]).toFixed(6)]), how: form.how || '', note: String(form.note || '').slice(0, 1000),
      by: String(form.name || '').slice(0, 120), app: form.app || '' };
    return fetch(BASE + '.netlify/functions/fixes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(r => r.json().catch(() => ({})).then(j => r.ok ? Object.assign({ ok: true }, j) : { ok: false, error: j.error || ('HTTP ' + r.status) }))
      .catch(e => ({ ok: false, error: String(e && e.message || e) }));
  };
  window.GGP_CHECKS = S;
})();
