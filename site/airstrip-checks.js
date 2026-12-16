/* GeezerGeek Pilot — shared airstrip checks, v1.1 (15-Dec-2026, Wayne). Copy unchanged into each app that uses it
 * (Mexican Airstrips, Planning Emergency Airstrips); the data files are read from Mexican Airstrips' site only.
 *
 * What it does for one AFAC airstrip record (the shape netlify/functions/afac.js returns: file, des, lat, lon, rwy, len_m):
 *   1. Reviewed corrections (data/corrections.json): an entry keyed by AFAC permit file, applied only while AFAC still
 *      lists the values the correction replaced ("afac_before"). If AFAC changes them, the entry stops applying and the
 *      app says so, so a new official value is never silently overridden. Entries are added only after Wayne's review.
 *   2. OurAirports position (data/mx-oa-points.json, built by tools/checks/build_oa_points.py): an alert when
 *      OurAirports puts the airstrip more than OA_ALERT_M from AFAC's point. Set at 350 m from a 15-Dec-2026 check
 *      against OpenStreetMap runways (131 airstrips): at 350 m it caught all 10 where AFAC's point was off the runway,
 *      with 7 false alarms; LGY (366 m) is the case that started it.
 *   3. A standing note for runways drawn from AFAC's numbers alone: in the same check AFAC's numbers were more than
 *      10° off OpenStreetMap's runway heading at 33 of 176 airstrips (19%).
 *
 * API (window.GGP_CHECKS):
 *   load(base)            -> Promise; base = Mexican Airstrips' site root, e.g. 'https://airfield-kml-builder.netlify.app/'
 *   ready                 -> true once both files loaded (each may fail on its own; checks then skip that part)
 *   correction(rec)       -> null | { entry, state: 'apply' | 'afac-changed' }
 *   oa(rec)               -> null | { lat, lon, ident, m (metres from AFAC's point), dir (from AFAC's point, 8-point) }
 *   notes(rec, opt)       -> [{ cls: 'ok'|'info'|'warn', html, key }]  opt: { es: bool, source: 'pilot'|'correction'|'osm'|'starter'|'' }
 *   flagged(rec)          -> true when any note is a warn (list markers)
 *   suggestMail(rec, ends, app) -> mailto: link carrying the proposed runway ends for Wayne's review (short plain text)
 *   suggestText(rec, ends, app) -> the same text, for a Copy button where the email app won't open
 * NOT FOR NAVIGATION. */
(function(){
  'use strict';
  const VERSION = '1.1', OA_ALERT_M = 350, FEEDBACK = ['waynemcc', 'wamware.com'].join('@');
  let COR = null, OA = null;
  const S = { ready: false, VERSION, OA_ALERT_M };
  const R = 6371008.8, rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
  const dist = (a, b) => { const [la1, lo1, la2, lo2] = [a[0], a[1], b[0], b[1]].map(rad); const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2; return 2 * R * Math.asin(Math.min(1, Math.sqrt(h))); };
  const brg = (a, b) => { const [la1, lo1, la2, lo2] = [a[0], a[1], b[0], b[1]].map(rad); const y = Math.sin(lo2 - lo1) * Math.cos(la2), x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(lo2 - lo1); return (deg(Math.atan2(y, x)) + 360) % 360; };
  const C8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'], C8ES = { N:'N', NE:'NE', E:'E', SE:'SE', S:'S', SW:'SO', W:'O', NW:'NO' };
  const card = b => C8[Math.round(((b % 360) + 360) % 360 / 45) % 8];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const key = r => String((r && r.file) || '').trim().replace(/[-\s]+/g, ' ').toUpperCase();
  const fmtD = (iso, es) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); if (!m) return iso || ''; const M = es ? ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'] : ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']; return `${m[3]}-${M[+m[2] - 1]}-${m[1]}`; };
  const nums = a => (a || []).map(x => parseInt(x, 10)).filter(n => n >= 1 && n <= 36).sort((x, y) => x - y).join('/');

  S.load = function(base){
    base = base || '';
    const get = f => fetch(base + 'data/' + f, { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).catch(() => null);
    return Promise.all([get('corrections.json'), get('mx-oa-points.json')]).then(([c, o]) => {
      COR = {}; (c && c.entries || []).forEach(e => { COR[key(e)] = e; });
      OA = (o && o.rows) || {};
      S.ready = true; return S;
    });
  };

  S.correction = function(rec){
    if (!COR || !rec) return null;
    const e = COR[key(rec)]; if (!e) return null;
    const b = e.afac_before || {};
    const same = rec.lat != null && b.lat != null && dist([rec.lat, rec.lon], [b.lat, b.lon]) < 2
      && nums(rec.rwy) === nums(b.rwy) && (b.len_m == null || rec.len_m === b.len_m);
    return { entry: e, state: same ? 'apply' : 'afac-changed' };
  };
  S.ends = function(rec){ const c = S.correction(rec); return c && c.state === 'apply' && Array.isArray(c.entry.runway_ends) && c.entry.runway_ends.length === 2 ? c.entry.runway_ends.map(p => p.slice()) : null; };

  S.oa = function(rec){
    if (!OA || !rec || rec.lat == null) return null;
    const p = OA[key(rec)] || OA[rec.file]; if (!p) return null;
    const A = [rec.lat, rec.lon], B = [p[0], p[1]];
    return { lat: p[0], lon: p[1], ident: p[2], m: dist(A, B), dir: card(brg(A, B)) };
  };

  S.notes = function(rec, opt){
    opt = opt || {}; const es = !!opt.es, out = [], T = (en, sp) => es ? sp : en;
    if (!rec || rec.icao) return out;
    const c = S.correction(rec);
    if (c && c.state === 'apply'){
      const e = c.entry;
      out.push({ key: 'cor', cls: opt.source === 'pilot' ? 'info' : 'ok',
        html: (opt.source === 'pilot' ? T('A reviewed correction exists for this airstrip, but the runway ends you placed are used. ', 'Hay una corrección revisada para esta pista, pero se usan los extremos que tú colocaste. ') : T('<b>Corrected runway</b> (GeezerGeek Pilot, reviewed ', '<b>Pista corregida</b> (GeezerGeek Pilot, revisada el ') + esc(fmtD(e.date, es)) + '): ')
          + esc(es ? (e.summary_es || e.summary_en) : e.summary_en) + T(' Basis: ', ' Sustento: ') + esc(e.basis || '') + '.' });
    } else if (c){
      out.push({ key: 'cor-old', cls: 'warn', html: T(`AFAC's figures for this airstrip have changed since GeezerGeek Pilot's correction of ${esc(fmtD(c.entry.date, es))}, so that correction is no longer applied. Check the runway against the satellite view.`, `Las cifras de la AFAC para esta pista cambiaron desde la corrección de GeezerGeek Pilot del ${esc(fmtD(c.entry.date, es))}, así que ya no se aplica. Revisa la pista en la vista de satélite.`) });
    }
    const o = S.oa(rec), corrected = c && c.state === 'apply';
    if (o && o.m > OA_ALERT_M && !corrected && opt.source !== 'osm' && opt.source !== 'pilot'){
      const m = Math.round(o.m / 10) * 10;
      out.push({ key: 'oa', cls: 'warn', html: T(`<b>Possible position error.</b> OurAirports (${esc(o.ident)}) puts this airstrip about <span class="mono">${m.toLocaleString('en-US')} m</span> ${o.dir} of AFAC's point. One of the two is off: check the satellite view, and if the drawn runway isn't on the airstrip, use <b>Place runway on imagery</b>.`,
        `<b>Posible error de posición.</b> OurAirports (${esc(o.ident)}) ubica esta pista a unos <span class="mono">${m.toLocaleString('en-US')} m</span> al ${C8ES[o.dir]} del punto de la AFAC. Uno de los dos está mal: revisa la vista de satélite y, si la pista dibujada no está sobre la pista, usa <b>Colocar la pista en la imagen</b>.`) });
    }
    if (opt.source === 'starter') out.push({ key: 'est', cls: 'warn', html: T(`<b>Runway heading is an estimate</b> from AFAC's runway numbers, which are often 10° or more off the real heading (about 1 in 5 airstrips checked against OpenStreetMap). Check it against the satellite view, and use <b>Place runway on imagery</b> if it doesn't line up.`,
      `<b>El rumbo de la pista es una estimación</b> a partir de los números de pista de la AFAC, que a menudo difieren 10° o más del rumbo real (cerca de 1 de cada 5 pistas comparadas con OpenStreetMap). Revísalo en la vista de satélite y usa <b>Colocar la pista en la imagen</b> si no coincide.`) });
    return out;
  };
  S.flagged = rec => S.notes(rec, { source: '' }).some(n => n.cls === 'warn');

  // v1.1 (15-Dec-2026, Wayne: the email didn't open from Chrome into Gmail): short plain-text body (was ~1,700 characters
  // of URL-encoded JSON); the same text is offered for copying (suggestText) where the email app won't open
  S.suggestText = function(rec, ends, app){
    const f6 = p => `${(+p[0]).toFixed(6)}, ${(+p[1]).toFixed(6)}`;
    return [`Airstrip correction: ${rec.des || ''} ${rec.name || ''} (AFAC ${rec.file})`,
      `End 1: ${f6(ends[0])}`, `End 2: ${f6(ends[1])}`,
      `Length ${Math.round(dist(ends[0], ends[1])).toLocaleString('en-US')} m, heading ${Math.round(brg(ends[0], ends[1]) % 180)} deg true`,
      `AFAC lists: ${f6([rec.lat, rec.lon])}, RWY ${(rec.rwy || []).join('/') || '-'}, ${rec.len_m || '?'} m`,
      `From: ${app || ''}`, '', 'How do you know (landed there, imagery, photo)?', ''].join('\n');
  };
  S.suggestMail = function(rec, ends, app){
    return 'mailto:' + FEEDBACK + '?subject=' + encodeURIComponent(`Airstrip correction: ${rec.des || ''} (${rec.file})`) + '&body=' + encodeURIComponent(S.suggestText(rec, ends, app));
  };
  window.GGP_CHECKS = S;
})();
