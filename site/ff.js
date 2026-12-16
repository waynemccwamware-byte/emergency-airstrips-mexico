/* Planning Emergency Airstrips in Mexico — v0.3: ForeFlight content pack for a route's emergency airstrips.
 *
 * Builds, in the browser, a content pack (manifest + map layers + user waypoints) for the airstrips ticked in the
 * list, and hands it to netlify/functions/pack.js (copied from Mexican Airstrips) for a short link ForeFlight opens:
 *   layers/<NAME> Route.kml     route and corridor outline, dashed and thinner than in the app (Wayne)
 *   layers/<NAME> Airstrips.kml runways, traffic patterns, visual approaches (each optional)
 *   navdata/<NAME> Waypoints.kml one user waypoint per airstrip, <code>_EMG (Mexican Airstrips uses <code>_AFAC)
 *   navdata/<wp>AFAC record.pdf   (v0.8) each waypoint's AFAC record as a one-page PDF, as Mexican Airstrips attaches to <code>_AFAC
 * Geometry is Mexican Airstrips' (v0.94): runway from OpenStreetMap when it has one near AFAC's point, else a runway
 * drawn from AFAC's point, runway numbers, length and WMM-2025 variation ("estimate"); patterns ¾ NM either side,
 * base turns 1 NM past each end, terrain-checked per quadrant (v0.28);
 * visual approaches modeled on Garmin's calculated visuals with the always-on terrain check (fails closed).
 * Exposes window.FF. NOT FOR NAVIGATION. */
(function(){
  'use strict';
  const R = 6371008.8, NM_M = 1852;
  const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const ft = m => Math.round(m / 0.3048);
  const pad2 = s => /^\d$/.test(String(s).trim()) ? '0' + String(s).trim() : String(s).trim();
  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'], MESES = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
  // v0.19: the pack's text follows the page language (set per build); identifiers and file names stay as they are
  let ES = false;
  const tx = (en, es) => ES ? es : en;
  const today = () => { const d = new Date(); return `${String(d.getDate()).padStart(2, '0')}-${(ES ? MESES : MONTHS)[d.getMonth()]}-${d.getFullYear()}`; };
  const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

  // ---------- geodesy (as in Mexican Airstrips) ----------
  function dist(a, b){ const [la1, lo1, la2, lo2] = [a[0], a[1], b[0], b[1]].map(rad); const h = Math.sin((la2-la1)/2)**2 + Math.cos(la1)*Math.cos(la2)*Math.sin((lo2-lo1)/2)**2; return 2 * R * Math.asin(Math.sqrt(h)); }
  function brg(a, b){ const [la1, lo1, la2, lo2] = [a[0], a[1], b[0], b[1]].map(rad); const y = Math.sin(lo2-lo1)*Math.cos(la2), x = Math.cos(la1)*Math.sin(la2) - Math.sin(la1)*Math.cos(la2)*Math.cos(lo2-lo1); return (deg(Math.atan2(y, x)) + 360) % 360; }
  function dest(p, b, d){ const la = rad(p[0]), lo = rad(p[1]), br = rad(b), dr = d / R; const la2 = Math.asin(Math.sin(la)*Math.cos(dr) + Math.cos(la)*Math.sin(dr)*Math.cos(br)); const lo2 = lo + Math.atan2(Math.sin(br)*Math.sin(dr)*Math.cos(la), Math.cos(dr) - Math.sin(la)*Math.sin(la2)); return [deg(la2), deg(lo2)]; }
  const enu = o => ({ to: p => [rad(p[1]-o[1]) * R * Math.cos(rad(o[0])), rad(p[0]-o[0]) * R], from: q => [o[0] + deg(q[1]/R), o[1] + deg(q[0]/(R*Math.cos(rad(o[0]))))] });
  function track(a, b, p){ const f = enu(a), B = f.to(b), P = f.to(p), L = Math.hypot(B[0], B[1]) || 1; const ux = B[0]/L, uy = B[1]/L; return { along: P[0]*ux + P[1]*uy, cross: P[0]*uy - P[1]*ux, len: L }; }
  const angDiff = (a, b) => ((a - b) % 360 + 540) % 360 - 180;
  const variation = (lat, lon) => { try { return window.WMM ? window.WMM.declination(lat, lon, new Date()) : null; } catch (e){ return null; } };

  // ---------- surface colors (Mexican Airstrips' SURF) ----------
  const SURF = { asphalt:'#1e1e1e', concrete:'#8f8f8f', dirt:'#6e4321', gravel:'#73695a', grass:'#3d6b2c', water:'#1f5f99', unknown:'#4a4a56' };
  const SURF_WORDS = [['asphalt', /ASFALT|PAVIMENTO|ASPHALT|PAVED|\bASP/], ['concrete', /CONCRET|CEMENTO|CONCRETE/], ['gravel', /GRAVA|GRAVEL|PIEDRA|CALICHE|REVESTIMIENTO/],
    ['dirt', /TERRAC|TERRAERIA|TIERRA|TERRENO|SUELO|ARCILLA|TEPETATE|DIRT|EARTH|GROUND|COMPACTED|SAND|UNPAVED/], ['grass', /PASTO|GRASS/], ['water', /AGUA|ACUATIC|WATER/]];
  function surfCat(s){ const t = norm(s); if (!t) return null; let best = null, at = 1e9; for (const [k, rx] of SURF_WORDS){ const m = rx.exec(t); if (m && m.index < at){ at = m.index; best = k; } } return best; }
  const kmlColor = (hex, a) => (a + hex.slice(5, 7) + hex.slice(3, 5) + hex.slice(1, 3)).toLowerCase();

  // ---------- OpenStreetMap runway (netlify/functions/osm.js, cached on the device a week) ----------
  const OSM_KEY = 'mxEmergency.osm.';
  async function osmRunways(r){
    const key = OSM_KEY + r.lat.toFixed(5) + ',' + r.lon.toFixed(5);
    try { const c = JSON.parse(localStorage.getItem(key) || 'null'); if (c && Date.now() - c.at < 7 * 864e5) return c.rw; } catch (e){}
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 20000);
    try {
      const res = await fetch(`/.netlify/functions/osm?lat=${r.lat.toFixed(5)}&lon=${r.lon.toFixed(5)}`, { signal: ctl.signal });
      const d = await res.json();
      if (!res.ok || !Array.isArray(d.elements)) throw new Error(d.error || 'HTTP ' + res.status);
      const rw = d.elements.filter(e => e.tags && e.tags.aeroway === 'runway' && e.type === 'way' && (e.geometry || []).length >= 2).map(runwayFromWay);
      try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), rw })); } catch (e){}
      return rw;
    } finally { clearTimeout(t); }
  }
  function runwayFromWay(e){
    const t = e.tags || {}, p = e.geometry.filter(Boolean).map(g => [g.lat, g.lon]);
    const closed = p.length > 3 && dist(p[0], p[p.length - 1]) < 1;
    let a = p[0], b = p[p.length - 1], width = parseFloat(t.width) || null;
    if (closed || p.length > 2){
      let best = 0;
      for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++){ const d = dist(p[i], p[j]); if (d > best){ best = d; a = p[i]; b = p[j]; } }
      if (closed){
        const crosses = p.map(q => track(a, b, q).cross), lo = Math.min(...crosses), hi = Math.max(...crosses), mid = (lo + hi) / 2;
        const f = enu(a), A = f.to(a), B = f.to(b), L = Math.hypot(B[0] - A[0], B[1] - A[1]), nx = (B[1] - A[1]) / L, ny = -(B[0] - A[0]) / L;
        a = f.from([A[0] + nx * mid, A[1] + ny * mid]); b = f.from([B[0] + nx * mid, B[1] + ny * mid]);
        if (!width) width = hi - lo;
      }
    }
    return { a, b, ref: t.ref || '', surface: t.surface || '', width };
  }
  // runway drawn from AFAC's figures (Mexican Airstrips' "starter runway")
  function starterRunway(r){
    if (!r.len) return null;
    const des = (r.rwyArr || []).map(x => parseInt(x, 10)).filter(n => n >= 1 && n <= 36);
    if (!des.length) return null;
    const v = variation(r.lat, r.lon); if (v == null) return null;
    const low = Math.min(...des), tru = (low * 10 + v + 360) % 360, P = [r.lat, r.lon];
    return { a: dest(P, (tru + 180) % 360, r.len / 2), b: dest(P, tru, r.len / 2), ref: '', surface: '', width: null, starter: true };
  }
  // the airstrip's runway: OpenStreetMap's nearest to AFAC's point (within 1.5 km), else the estimate from AFAC's figures
  async function runwayFor(r){
    let rw = null, osmNote = '';
    // v0.32 (v0.36 of the app): runway ends the pilot placed in the Preview pop-up (Mexican Airstrips embed, saved here by
    // the page), else GeezerGeek Pilot's reviewed correction (shared site/airstrip-checks.js), else OpenStreetMap, else the estimate
    const rec = r.rec || {}, pe = window.EMG_PILOT_ENDS ? window.EMG_PILOT_ENDS(rec) : null;
    const ce = !pe && window.GGP_CHECKS && GGP_CHECKS.ready ? GGP_CHECKS.ends(rec) : null;
    if (pe || ce){ const e = pe || ce; rw = { a: e[0].slice(), b: e[1].slice(), ref: '', surface: '', width: null, pilot: !!pe, corrected: !pe }; }
    else try {
      const list = (await osmRunways(r)).filter(x => { const t = track(x.a, x.b, [r.lat, r.lon]); return Math.abs(t.cross) < 1500 && t.along > -1500 && t.along < t.len + 1500; });
      list.sort((x, y) => Math.abs(track(x.a, x.b, [r.lat, r.lon]).cross) - Math.abs(track(y.a, y.b, [r.lat, r.lon]).cross));
      rw = list[0] || null;
    } catch (e){ osmNote = tx('OpenStreetMap unavailable', 'OpenStreetMap no disponible'); }
    if (!rw) rw = starterRunway(r);
    if (!rw) return null;
    const tb = brg(rw.a, rw.b);
    const des = ((r.rwyArr || []).length === 2 ? r.rwyArr : (rw.ref || '').split('/')).map(s => parseInt(s, 10)).filter(n => n >= 1 && n <= 36);
    if (des.length === 2){ const fit = n => Math.abs(angDiff(n * 10, tb)); const [x, y] = fit(des[0]) <= fit(des[1]) ? des : [des[1], des[0]]; rw.labA = pad2(x); rw.labB = pad2(y); }
    if (!rw.labA){ const v = variation(rw.a[0], rw.a[1]); if (v != null){ const num = h => Math.round((((h - v) % 360) + 360) % 360 / 10) || 36; rw.labA = pad2(num(tb)); rw.labB = pad2(num((tb + 180) % 360)); rw.labEst = true; } }
    rw.width = r.wid || rw.width || 15;
    rw.src = rw.pilot ? tx('runway ends placed by the pilot on satellite imagery (Preview pop-up, saved on this device)', 'extremos de pista colocados por el piloto sobre imágenes de satélite (ventana de vista previa, guardados en este dispositivo)')
      : rw.corrected ? tx("GeezerGeek Pilot's reviewed correction, measured on satellite imagery (AFAC's listed figures differ)", 'corrección revisada de GeezerGeek Pilot, medida sobre imágenes de satélite (las cifras de la AFAC difieren)')
      : rw.starter ? tx(`estimated from AFAC's point, runway numbers and length (WMM-2025 variation); not checked against imagery`, 'estimada a partir del punto, números de pista y longitud de la AFAC (variación WMM-2025); no revisada contra imágenes') + (osmNote ? ' (' + osmNote + ')' : '')
      : tx('OpenStreetMap runway (© OpenStreetMap contributors, ODbL)', 'pista de OpenStreetMap (© colaboradores de OpenStreetMap, ODbL)');
    return rw;
  }

  // ---------- traffic patterns (Mexican Airstrips v0.60: both sides, downwind arrows, midfield dot, TPA label) ----------
  // v0.28 (as Mexican Airstrips v1.25–v1.27, Wayne): ¾ NM either side (ForeFlight's default for his aircraft), base turns
  // 1.33 widths past each runway end (1 NM), and a quadrant (midfield downwind → base → final → threshold) that fails the
  // pattern terrain check (patCheck) is left out. Keep in step with Mexican Airstrips' patterns() / patUpdate().
  // ---------- v0.31: FAA obstacles in the terrain checks (as Mexican Airstrips v1.36; keep in step) ----------
  // data/mx-obstacles.json (FAA Daily Digital Obstacle File, country MX, refreshed weekly). An obstacle in a sampled slice
  // counts at its listed MSL top with no 50 ft terrain-model allowance. A failed load leaves the list empty.
  let OBSR = null;
  async function obsRows(){
    if (OBSR) return OBSR;
    try { const j = await (await fetch('data/mx-obstacles.json')).json(), c = j.cols, ix = n => c.indexOf(n);
      OBSR = j.rows.map(r => ({ lat: r[ix('lat')], lon: r[ix('lon')], type: r[ix('type')], agl: r[ix('agl')], msl: r[ix('amsl')] })); }
    catch (e){ OBSR = []; }
    return OBSR;
  }
  const obsNearRw = (rw, rows) => { const c = [(rw.a[0] + rw.b[0]) / 2, (rw.a[1] + rw.b[1]) / 2]; return rows.filter(o => Math.abs(o.lat - c[0]) < 0.25 && Math.abs(o.lon - c[1]) < 0.3 && dist(c, [o.lat, o.lon]) <= 12 * NM_M); };
  function obsHit(L, c, br, ds, w){
    if (!L || !L.length) return null;
    const kx = 111320 * Math.cos(rad(c[0])), sb = Math.sin(rad(br)), cb = Math.cos(rad(br)); let best = null;
    for (const o of L){ const dE = (o.lon - c[1]) * kx, dN = (o.lat - c[0]) * 110574, along = dE * sb + dN * cb, cross = dE * cb - dN * sb;
      if (Math.abs(along) <= ds / 2 && Math.abs(cross) <= w && (!best || o.msl > best.top)) best = { top: o.msl, p: [o.lat, o.lon], cross, o }; }
    return best;
  }
  const OBS_TYPE_ES = { 'TOWER':'torre', 'T-L TWR':'torre de línea de transmisión', 'BLDG':'edificio', 'STACK':'chimenea', 'CATENARY':'catenaria', 'POWER PLANT':'planta eléctrica', 'PLANT':'planta', 'TANK':'tanque', 'ANTENNA':'antena', 'POLE':'poste', 'WINDMILL':'aerogenerador', 'BRIDGE':'puente', 'SIGN':'anuncio', 'RIG':'plataforma' };
  const obsWhat = o => { const u = String(o.type || '').toUpperCase(); return { type: ES ? (OBS_TYPE_ES[u] || u.toLowerCase()) : u === 'T-L TWR' ? 'transmission-line tower' : u === 'BLDG' ? 'building' : u.toLowerCase(), agl: o.agl, msl: o.msl }; };
  const obsWhy = (x, caps) => { if (!x || !x.obs) return ''; const t = ES ? `La lectura viene de un obstáculo de la lista de la FAA: ${x.obs.type}, ${x.obs.agl} ft AGL (${x.obs.msl.toLocaleString('en-US')} ft MSL).` : `That reading is an FAA-listed obstacle: ${x.obs.type}, ${x.obs.agl} ft AGL (${x.obs.msl.toLocaleString('en-US')} ft MSL).`; return ' ' + (caps ? t.toUpperCase() : t); };
  const PAT_COLOR = '#33d1ff', VIS_COLOR = '#ffb000', PAT_W = 0.75, PAT_CLR_FT = 300;
  function patterns(rw, q){
    const h = brg(rw.a, rw.b), w = PAT_W * NM_M, A = rw.labA || 'end A', B = rw.labB || 'end B', bx = 1.33 * w;
    const mid = (p, q2, f = 0.5) => [p[0] + (q2[0] - p[0]) * f, p[1] + (q2[1] - p[1]) * f];
    const ok = k => !q || !q[k] || q[k].ok;
    const Fa = dest(rw.a, h + 180, bx), Fb = dest(rw.b, h, bx);
    const out = [-90, 90].map(o => { const Pa = dest(Fa, h + o, w), Pb = dest(Fb, h + o, w), M = mid(Pa, Pb), qa = ok(o < 0 ? 'AL' : 'AR'), qb = ok(o < 0 ? 'BR' : 'BL');
      return { name: ES ? `circuito RWY ${A} por la ${o < 0 ? 'izquierda' : 'derecha'} / RWY ${B} por la ${o < 0 ? 'derecha' : 'izquierda'}` : `RWY ${A} ${o < 0 ? 'left' : 'right'} / RWY ${B} ${o < 0 ? 'right' : 'left'} traffic`,
        lines: [...(qa ? [[M, Pa], [Pa, Fa]] : []), ...(qb ? [[M, Pb], [Pb, Fb]] : [])], arrows: [...(qa ? [[mid(Pa, Pb, 0.28), h + 180]] : []), ...(qb ? [[mid(Pa, Pb, 0.72), h]] : [])], dots: qa || qb ? [M] : [] }; }).filter(P => P.lines.length);
    const fA = ok('AL') || ok('AR'), fB = ok('BL') || ok('BR');
    if (fA || fB) out.push({ name: ES ? `final RWY ${A} y ${B}` : `RWY ${A} and ${B} final`, lines: [...(fA ? [[Fa, rw.a]] : []), ...(fB ? [[Fb, rw.b]] : [])], arrows: [], dots: [] });
    return out;
  }
  // v0.28: each quadrant flown as Fly the approach flies it (TPA to abeam the threshold, 500 ft above the threshold where base
  // turns final, 50 ft over the threshold); terrain every 50 m on the path and 60 m either side; 300 ft required (Wayne),
  // on final shrinking in step with the path (300 ft at the turn to final, 0 at the threshold), as Mexican Airstrips v1.28. Returns { AL, AR, BL, BR: { ok, c, leg, d } }.
  async function patCheck(rw, r){
    const h0 = brg(rw.a, rw.b), w = PAT_W * NM_M, bx = 1.33 * w, mid = [(rw.a[0] + rw.b[0]) / 2, (rw.a[1] + rw.b[1]) / 2];
    const quad = (endA, left) => { const crs = endA ? h0 : (h0 + 180) % 360, thr = endA ? rw.a : rw.b, off = crs + (left ? -90 : 90), Fq = dest(thr, crs + 180, bx), P = dest(Fq, off, w), T = dest(thr, off, w), M = dest(mid, off, w);
      const legs = [['downwind', M, T], ['downwind', T, P], ['base', P, Fq], ['final', Fq, thr]], out = []; let s = 0;
      legs.forEach(([leg, a, b]) => { const L = dist(a, b), n = Math.max(1, Math.ceil(L / 50)), br = brg(a, b);
        for (let k = 0; k < n; k++){ const c = dest(a, br, L * k / n); out.push({ leg, s: s + L * k / n, br, ds: L / n, pts: [c, dest(c, br + 90, 60), dest(c, br - 90, 60)] }); } s += L; });
      out.push({ leg: 'final', s, pts: [thr] }); return { thr, out, total: s, sAbeam: dist(M, T), sTurn: s - dist(Fq, thr) }; };
    const Q = { AL: quad(true, true), AR: quad(true, false), BL: quad(false, true), BR: quad(false, false) }, need = new Set();
    Object.values(Q).forEach(S => S.out.forEach(x => x.pts.forEach(p => { const [fx, fy] = tileXY(p); need.add(`${Math.floor(fx)}/${Math.floor(fy)}`); })));
    await Promise.all([...need].map(async k => { const [x, y] = k.split('/').map(Number); tileNow[k] = await getTile(x, y); }));
    const OL = obsNearRw(rw, await obsRows());   // v0.31
    const res = {};
    for (const [k, S] of Object.entries(Q)){
      const thrFt = elevM(S.thr) * FT_PER_M, tpa = tpaFt(r) != null ? tpaFt(r) : thrFt + 1000;
      const alt = s => s <= S.sAbeam ? tpa : s <= S.sTurn ? tpa + (thrFt + 500 - tpa) * (s - S.sAbeam) / Math.max(1, S.sTurn - S.sAbeam) : thrFt + 500 - 450 * (s - S.sTurn) / Math.max(1, S.total - S.sTurn);
      let worst = null;
      for (const x of S.out){ const ob = x.br != null ? obsHit(OL, x.pts[0], x.br, x.ds, 60) : null, tT = Math.max(...x.pts.map(elevM)) * FT_PER_M, useOb = !!ob && ob.top > tT, a2 = alt(x.s), terr = useOb ? ob.top : tT, short = (a2 - terr) - (x.leg === "final" ? PAT_CLR_FT * Math.max(0, Math.min(1, (a2 - thrFt - 50) / 450)) : PAT_CLR_FT);
        if (!worst || short < worst.short) worst = { short, c: Math.round(a2 - terr), leg: x.leg, d: Math.round((S.total - x.s) / NM_M * 10) / 10, obs: useOb ? obsWhat(ob.o) : null }; }
      res[k] = { ok: worst.short >= 0, c: worst.c, leg: worst.leg, d: worst.d, obs: worst.obs };
    }
    return res;
  }
  const PAT_LEG = { downwind: ['downwind', 'tramo a favor del viento'], base: ['base', 'tramo básico'], final: ['final', 'final'] };
  const patOmitted = (rw, q) => !q ? [] : Object.entries(q).filter(([, v]) => !v.ok).map(([k, v]) => { const id = k[0] === 'A' ? (rw.labA || 'end A') : (rw.labB || 'end B'), side = k[1] === 'L' ? tx('left', 'izquierda') : tx('right', 'derecha');
    return (ES ? `sin circuito por la ${side} para la RWY ${id}: terreno a ${v.c < 0 ? `${-v.c} ft sobre` : `solo ${v.c} ft debajo de`} la trayectoria en el ${PAT_LEG[v.leg][1]}, a ${v.d} NM del umbral (se piden ${PAT_CLR_FT} ft)`
      : `no RWY ${id} ${side} traffic: terrain ${v.c < 0 ? `${-v.c} ft above` : `only ${v.c} ft below`} the path on ${PAT_LEG[v.leg][0]}, ${v.d} NM from the threshold (${PAT_CLR_FT} ft required)`) + obsWhy(v); });
  function dashes(leg, on, off){ const [p, q] = leg, L = dist(p, q), segs = [], at = f => [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]; for (let x = 0; x < L; x += on + off) segs.push([at(x / L), at(Math.min(L, x + on) / L)]); return segs; }
  // a dashed polyline: dash pattern carried on across the corners
  function dashPath(pts, on, off){
    const segs = []; let carry = 0, drawing = true, cur = null;
    for (let i = 0; i < pts.length - 1; i++){
      const p = pts[i], q = pts[i + 1], L = dist(p, q); if (!L) continue;
      const at = f => [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
      let x = 0;
      while (x < L){
        const left = (drawing ? on : off) - carry, step = Math.min(left, L - x);
        if (drawing){ if (!cur) cur = [at(x / L)]; cur.push(at((x + step) / L)); }
        x += step; carry += step;
        if (carry >= (drawing ? on : off) - 1e-6){ if (drawing && cur){ segs.push(cur); cur = null; } drawing = !drawing; carry = 0; }
      }
    }
    if (cur && cur.length > 1) segs.push(cur);
    return segs;
  }
  const arrow = ([tip, b], len = 120) => [dest(tip, b + 150, len), tip, dest(tip, b - 150, len)];
  const ring = (c, r = 45) => Array.from({ length: 13 }, (_, i) => dest(c, i * 30, r));
  const tpaFt = r => r.elev != null ? Math.round((ft(r.elev) + 1000) / 10) * 10 : null;

  // ---------- visual approaches (Mexican Airstrips v0.67–v0.78), terrain via netlify/functions/terrain.js ----------
  const TER_Z = 12, TAN3 = Math.tan(rad(3)), TAN2 = Math.tan(rad(2)), FT_PER_M = 1 / 0.3048, VIS_LEN = 5, VIS_START_NM = 0.5, VIS_TOL_FT = 50;
  const VIS_CAUTION_ES = 'PRECAUCIÓN: SOLO ORIENTATIVA. SOLO PARA CONCIENCIA SITUACIONAL. No es un procedimiento de aproximación por instrumentos y no es apta para navegación. La trayectoria de 3°, los puntos y las altitudes los calcula esta app; ninguna autoridad los publica ni los revisa. La revisión de terreno usa un modelo de terreno y los obstáculos de la lista de la FAA, que cubre México solo de forma limitada: faltan muchas torres, cables, árboles y edificios, y no garantiza el franqueamiento de terreno ni de obstáculos. Úsala solo en VMC con la pista a la vista. Tú eres responsable de evitar terreno, obstáculos y tránsito.';
  const VIS_CAUTION_EN = 'CAUTION: ADVISORY ONLY. FOR SITUATIONAL AWARENESS ONLY. Not an instrument approach procedure and not for navigation. The 3° path, fixes and altitudes are calculated by this app; no authority publishes or checks them. The terrain check uses a terrain model plus the FAA obstacle list, which covers Mexico only to a limited extent: many towers, wires, trees and buildings are missing, and it does not guarantee terrain or obstacle clearance. Use only in VMC with the runway in sight. You are responsible for terrain, obstacle and traffic avoidance.';
  let VIS_CAUTION = VIS_CAUTION_EN;
  const tiles = new Map(), tileNow = {};
  const tileXY = p => { const n = 2 ** TER_Z, s = Math.log(Math.tan(rad(p[0])) + 1 / Math.cos(rad(p[0]))); return [(p[1] + 180) / 360 * n, (1 - s / Math.PI) / 2 * n]; };
  function getTile(x, y){
    const k = `${TER_Z}/${x}/${y}`;
    if (!tiles.has(k)) tiles.set(k, (async () => {
      const res = await fetch(`/.netlify/functions/terrain?z=${TER_Z}&x=${x}&y=${y}`);
      if (!res.ok) throw new Error('terrain ' + res.status);
      const bmp = await createImageBitmap(await res.blob());
      const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height;
      const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(bmp, 0, 0);
      const d = cx.getImageData(0, 0, bmp.width, bmp.height).data, a = new Float32Array(bmp.width * bmp.height);
      for (let i = 0; i < a.length; i++) a[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
      return { w: bmp.width, h: bmp.height, a };
    })().catch(e => { tiles.delete(k); throw e; }));
    return tiles.get(k);
  }
  function elevM(p){
    const [fx, fy] = tileXY(p), tx = Math.floor(fx), ty = Math.floor(fy), t = tileNow[`${tx}/${ty}`];
    const px = (fx - tx) * t.w - .5, py = (fy - ty) * t.h - .5;
    const i = Math.max(0, Math.min(t.w - 2, Math.floor(px))), j = Math.max(0, Math.min(t.h - 2, Math.floor(py)));
    const u = Math.max(0, Math.min(1, px - i)), v = Math.max(0, Math.min(1, py - j)), g = (a, b) => t.a[b * t.w + a];
    return g(i, j) * (1 - u) * (1 - v) + g(i + 1, j) * u * (1 - v) + g(i, j + 1) * (1 - u) * v + g(i + 1, j + 1) * u * v;
  }
  const visHalf = d => Math.min(0.1 * NM_M, 60 + 0.08 * d * NM_M);
  const visSamples = e => { const out = []; for (let k = 1; k <= VIS_LEN * 10; k++){ const d = k / 10, c = dest(e.thr, e.back, d * NM_M), w = visHalf(d); out.push({ d, pts: [c, dest(c, e.back + 90, w), dest(c, e.back - 90, w)] }); } return out; };
  // v0.24 (04-Dec-2026, from Mexican Airstrips v1.15–v1.16; Wayne, PCH RWY 13): information only, never shortens or
  // removes a visual approach. (a) inside 0.5 NM: same corridor every 0.05 NM, worst clearance under the 3° path;
  // (b) TERPS-style 20:1 visual area (FAA Order 8260.3G para 3-3-2: starts 200 ft from the threshold, half-width
  // 200 ft + 0.15 × distance from that start, 1 ft per 20 ft from threshold elevation), to 1 NM, no tolerance.
  // Keep in step with Mexican Airstrips' visInner / vis20 / visNearText.
  const visInner = e => { const out = []; for (let k = 1; k <= 9; k++){ const d = k / 20, c = dest(e.thr, e.back, d * NM_M), w = visHalf(d); out.push({ d, pts: [c, dest(c, e.back + 90, w), dest(c, e.back - 90, w)] }); } return out; };
  const V20_START_M = 200 * 0.3048, V20_END_M = NM_M, V20_TOL_FT = 50;   // v0.25: same 50 ft allowance as the main check (Wayne)
  const vis20 = e => { const out = []; for (let m = V20_START_M; m <= V20_END_M + 1e-6; m += 30){ const dFt = (m - V20_START_M) / 0.3048, hw = (200 + 0.15 * dFt) * 0.3048, c = dest(e.thr, e.back, m);
    out.push({ d: m / NM_M, dFt, hw, pts: [c, dest(c, e.back + 90, hw / 2), dest(c, e.back + 90, hw), dest(c, e.back - 90, hw / 2), dest(c, e.back - 90, hw)] }); } return out; };
  const r10 = v => (Math.round(v / 10) * 10).toLocaleString('en-US');
  const nmTxt = d => d.toFixed(2).replace(/0$/, '');
  const atSide = x => `${x.off ? (ES ? `a unos ${x.off.toLocaleString('en-US')} m ` : `about ${x.off.toLocaleString('en-US')} m `) : ''}${x.side}`;
  function visNearText(e){
    const n = e.near, v = e.v20, a = [];
    if (n) a.push(n.c < 0 ? (ES ? `Dentro de 0.5 NM: <b>el terreno rebasa la trayectoria de 3°</b> hasta por ${r10(-n.c)} ft, a ${nmTxt(n.d)} NM, ${atSide(n)}.` : `Inside 0.5 NM: <b>terrain penetrates the 3° path</b> by as much as ${r10(-n.c)} ft, ${nmTxt(n.d)} NM out, ${atSide(n)}.`)
      : (ES ? `Dentro de 0.5 NM: <b>franqueamiento mínimo del terreno</b> de ~${r10(n.c)} ft debajo de la trayectoria, a ${nmTxt(n.d)} NM, ${atSide(n)}.` : `Inside 0.5 NM: <b>minimal terrain clearance</b> of ~${r10(n.c)} ft below the path, ${nmTxt(n.d)} NM out, ${atSide(n)}.`));
    if (v) a.push((v.obs ? v.overReal > 0 : v.over > V20_TOL_FT) ? (ES ? `Superficie 20:1 (área visual tipo TERPS, de 200 ft a 1 NM): <b>el terreno la rebasa</b> hasta por ${r10(v.obs ? v.overReal : v.over)} ft, a ${nmTxt(v.d)} NM, ${atSide(v)}.` : `20:1 surface (TERPS-style visual area, 200 ft to 1 NM out): <b>terrain penetrates</b> it by as much as ${r10(v.obs ? v.overReal : v.over)} ft, ${nmTxt(v.d)} NM out, ${atSide(v)}.`)
      : !v.obs && v.over > 0 ? (ES ? `Superficie 20:1 (área visual tipo TERPS, de 200 ft a 1 NM): <b>libre</b> dentro de la tolerancia de 50 ft del modelo de terreno (punto más alto ${r10(v.over)} ft sobre la superficie, a ${nmTxt(v.d)} NM).` : `20:1 surface (TERPS-style visual area, 200 ft to 1 NM out): <b>clear</b> within the terrain model's 50 ft allowance (highest point ${r10(v.over)} ft above the surface, ${nmTxt(v.d)} NM out).`)
      : (ES ? `Superficie 20:1 (área visual tipo TERPS, de 200 ft a 1 NM): <b>libre</b>; margen mínimo de ~${r10(-(v.obs ? v.overReal : v.over))} ft, a ${nmTxt(v.d)} NM.` : `20:1 surface (TERPS-style visual area, 200 ft to 1 NM out): <b>clear</b>; minimal margin of ~${r10(-(v.obs ? v.overReal : v.over))} ft, ${nmTxt(v.d)} NM out.`));
    if (n && n.obs) a[0] += obsWhy(n);   // v0.31
    if (v && v.obs) a[a.length - 1] += obsWhy(v);
    if (a.length) a.push(ES ? 'Solo informativo: no acorta ni quita la aproximación visual. Modelo de terreno; la línea 20:1 marca solo terreno a más de 50 ft sobre la superficie.' : 'Information only: does not shorten or remove the visual approach. Terrain model; the 20:1 line flags only terrain more than 50 ft above the surface.');
    return a;
  }
  async function visuals(rw){
    const h = brg(rw.a, rw.b);
    const ends = [{ id: rw.labA || 'end A', thr: rw.a, crs: h }, { id: rw.labB || 'end B', thr: rw.b, crs: (h + 180) % 360 }].map(e => ({ ...e, back: (e.crs + 180) % 360 }));
    const need = new Set();
    ends.forEach(e => [[e.thr], ...visSamples(e).map(s => s.pts), ...visInner(e).map(s => s.pts), ...vis20(e).map(s => s.pts)].flat().forEach(p => { const [fx, fy] = tileXY(p); need.add(`${Math.floor(fx)}/${Math.floor(fy)}`); }));
    await Promise.all([...need].map(async k => { const [x, y] = k.split('/').map(Number); tileNow[k] = await getTile(x, y); }));
    const OL = obsNearRw(rw, await obsRows());   // v0.31
    return ends.map(e => {
      const thrFt = elevM(e.thr) * FT_PER_M, alt = d => thrFt + 50 + d * NM_M * TAN3 * FT_PER_M;
      let pen = null, warn = null, penObs = null;
      for (const s of visSamples(e)){
        const ev = s.pts.map(elevM), k0 = ev.indexOf(Math.max(...ev)), ob = obsHit(OL, s.pts[0], e.back, 0.1 * NM_M, visHalf(s.d)), useOb = !!ob && ob.top + VIS_TOL_FT > ev[k0] * FT_PER_M;
        const k = k0, terr = useOb ? ob.top + VIS_TOL_FT : ev[k0] * FT_PER_M, realT = useOb ? ob.top : terr;   // v0.31: an obstacle gets no 50 ft allowance
        if (s.d >= VIS_START_NM - 1e-9 && terr > thrFt + s.d * NM_M * TAN2 * FT_PER_M + VIS_TOL_FT){
          if (s.d < 3){ if (!warn || alt(s.d) - realT < warn.c) warn = { d: s.d, c: alt(s.d) - realT, p: useOb ? ob.p : s.pts[k], obs: useOb ? obsWhat(ob.o) : null }; }
          else { pen = s.d; penObs = useOb ? obsWhat(ob.o) : null; break; }
        }
      }
      const sideOf = (k, n) => k === 0 ? (ES ? 'sobre el eje extendido' : 'on the extended centerline') : (k <= n) ? (ES ? 'a la izquierda del eje extendido' : 'left of the extended centerline') : (ES ? 'a la derecha del eje extendido' : 'right of the extended centerline');
      let near = null, v20 = null;
      for (const s of visInner(e)){
        const ev = s.pts.map(elevM), k0 = ev.indexOf(Math.max(...ev)), ob = obsHit(OL, s.pts[0], e.back, 0.05 * NM_M, visHalf(s.d)), useOb = !!ob && ob.top + VIS_TOL_FT > ev[k0] * FT_PER_M;   // v0.31
        const k = useOb ? (Math.abs(ob.cross) < 15 ? 0 : ob.cross > 0 ? 1 : 2) : k0, terr = useOb ? ob.top : ev[k0] * FT_PER_M, c = alt(s.d) - terr - (useOb ? VIS_TOL_FT : 0);
        if (!near || c < near.c) near = { d: s.d, c, cReal: alt(s.d) - terr, p: useOb ? ob.p : s.pts[k], side: sideOf(k, 1), off: useOb ? Math.round(Math.abs(ob.cross)) : k === 0 ? 0 : Math.round(visHalf(s.d)), obs: useOb ? obsWhat(ob.o) : null };
      }
      // v0.25 (as Mexican Airstrips v1.18; Wayne, PCH RWY 13): inside 0.5 NM, terrain more than 50 ft above the 3° path
      // itself = no visual approach for that end
      if (near && near.c < -VIS_TOL_FT && !(warn && warn.c <= near.c)) warn = { d: near.d, c: near.obs ? Math.min(near.cReal, -1) : near.c, p: near.p, obs: near.obs };
      if (near && near.obs) near.c = near.cReal;   // v0.31: report the obstacle's real clearance
      for (const s of vis20(e)){
        const ev = s.pts.map(elevM), k0 = ev.indexOf(Math.max(...ev)), ob = obsHit(OL, s.pts[0], e.back, 30, s.hw), useOb = !!ob && ob.top + V20_TOL_FT > ev[k0] * FT_PER_M;   // v0.31
        const k = useOb ? (Math.abs(ob.cross) < 15 ? 0 : ob.cross > 0 ? 1 : 3) : k0, terr = useOb ? ob.top : ev[k0] * FT_PER_M, over = terr - (thrFt + s.dFt / 20) + (useOb ? V20_TOL_FT : 0);
        if (!v20 || over > v20.over) v20 = { d: Math.round(s.d * 100) / 100, over, overReal: terr - (thrFt + s.dFt / 20), side: sideOf(k, 2), off: useOb ? Math.round(Math.abs(ob.cross)) : k === 0 ? 0 : Math.round(k % 2 ? s.hw / 2 : s.hw), obs: useOb ? obsWhat(ob.o) : null };
      }
      const state = warn && warn.c <= 0 ? 'none' : pen == null ? 'ok' : 'cut';
      const len = state === 'ok' ? VIS_LEN : state === 'none' ? 0 : Math.round((pen - 0.1) * 10) / 10;
      const fx = d => ({ d, p: dest(e.thr, e.back, d * NM_M), alt: Math.round(alt(d) / 10) * 10, above: Math.round((alt(d) - thrFt) / 10) * 10 });
      const marks = len ? [...new Set([2, 5].filter(d => d <= len + 1e-9).concat([len]))].sort((x, y) => x - y).map(fx) : [];
      return { ...e, len, warn, penObs, state, thrFt: Math.round(thrFt), near, v20, marks, out: dest(e.thr, e.back, len * NM_M) };
    });
  }

  // ---------- KML ----------
  const C5 = pts => pts.map(p => `${p[1].toFixed(5)},${p[0].toFixed(5)},0`).join(' ');
  const LS = pts => `<LineString><tessellate>1</tessellate><coordinates>${C5(pts)}</coordinates></LineString>`;
  const head = name => `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document>\n<name>${esc(name)}</name>\n`;
  const style = (id, hex, a, w, fill, fa) => `<Style id="${id}"><LineStyle><color>${kmlColor(hex, a)}</color><width>${w}</width></LineStyle>${fill ? `<PolyStyle><color>${kmlColor(fill, fa)}</color></PolyStyle>` : '<PolyStyle><fill>0</fill></PolyStyle>'}</Style>`;
  // v0.10: map-layer points are small dots (files/ggp-dot-*.png; pack.js turns the layer into a .kmz with them), not ForeFlight's
  // default pin — only the airstrip waypoints keep the pin (Wayne, 24-Nov-2026)
  // v0.16: colored dots = white PNG + IconStyle <color>, so ForeFlight (it appears) colors the label tag to match (Mexican Airstrips v1.03)
  const DOT_HEX = { amber: '#ffb000', red: '#e0705f', blue: '#33d1ff' };
  const ico = (n, sc) => `<IconStyle>${DOT_HEX[n] ? `<color>${kmlColor(DOT_HEX[n], 'ff')}</color>` : ''}<scale>${sc}</scale><Icon><href>files/ggp-dot-${n}.png</href></Icon></IconStyle>`;   // v0.17: ForeFlight colors the tag from <color> but doesn't tint the PNG, so colored PNGs stay
  const lbl = `<Style id="lbl">${ico('white', 0.7)}<LabelStyle><scale>1.0</scale></LabelStyle></Style>`;
  // v0.3 (Wayne): route and corridor dashed and thinner than in the app, so they don't clutter ForeFlight's map
  // v0.4 (Wayne): bolder, fully opaque orange; route and corridor are separate files (separate Map Layers toggles)
  function routeKml(name, W, a = {}){
    let k = head(name) + style('route', '#ff7a1a', 'ff', 3, null) + style('gap', '#e0302a', 'ff', 4, null) + `<Style id="gaplbl">${ico('red', 0.75)}<LabelStyle><color>ff2a30e0</color><scale>1.0</scale></LabelStyle></Style>\n`;
    const route = W.map(w => [w.lat, w.lon]);
    k += `<Placemark><name>${tx('Route', 'Ruta')} ${esc(W.map(w => w.code).join(' '))}</name><description><![CDATA[${tx('Route from Planning Emergency Airstrips in Mexico. NOT FOR NAVIGATION.', 'Ruta de Planeación de pistas de emergencia en México. NO APTA PARA NAVEGACIÓN.')}]]></description><styleUrl>#route</styleUrl><MultiGeometry>${dashPath(route, 3 * NM_M, 1 * NM_M).map(LS).join('')}</MultiGeometry></Placemark>\n`;
    // v0.9: the longest stretch with nothing in the corridor always goes out with the route (Wayne), dashed red, labeled with its length
    const g = a.gap;
    if (g && g.pts && g.pts.length > 1){
      const nm = Math.round(g.len), cn = a.corridor || 25;
      const d = ES ? `Tramo más largo sin nada en el corredor de ${cn} NM con los filtros de este paquete (${a.filters || 'sin filtros'}), del NM ${Math.round(g.a)} al ${Math.round(g.b)} de ${W.map(w => w.code).join(' ')}. Creado el ${today()}. NO APTO PARA NAVEGACIÓN.`
        : `Longest stretch with nothing in the ${cn} NM corridor with this pack's filters (${a.filters || 'no filters'}), from ${Math.round(g.a)} to ${Math.round(g.b)} NM along ${W.map(w => w.code).join(' ')}. Built ${today()}. NOT FOR NAVIGATION.`;
      k += `<Placemark><name>${esc(tx('No airstrip in corridor: ', 'Sin pista en el corredor: ') + nm + ' NM')}</name><description><![CDATA[${d.replace(/]]>/g, '')}]]></description><styleUrl>#gap</styleUrl><MultiGeometry>${dashPath(g.pts, 2 * NM_M, 1 * NM_M).map(LS).join('')}</MultiGeometry></Placemark>\n`;
      // label at the stretch's halfway point along the route
      let tot = 0; for (let i = 1; i < g.pts.length; i++) tot += dist(g.pts[i - 1], g.pts[i]);
      let m2 = g.pts[0], acc = 0;
      for (let i = 1; i < g.pts.length; i++){ const L = dist(g.pts[i - 1], g.pts[i]); if (acc + L >= tot / 2){ const t = L ? (tot / 2 - acc) / L : 0; m2 = [g.pts[i - 1][0] + t * (g.pts[i][0] - g.pts[i - 1][0]), g.pts[i - 1][1] + t * (g.pts[i][1] - g.pts[i - 1][1])]; break; } acc += L; }
      k += `<Placemark><name>${esc(tx('No airstrip in corridor: ', 'Sin pista en el corredor: ') + nm + ' NM')}</name><description><![CDATA[${d.replace(/]]>/g, '')}]]></description><styleUrl>#gaplbl</styleUrl><Point><coordinates>${m2[1].toFixed(6)},${m2[0].toFixed(6)},0</coordinates></Point></Placemark>\n`;
    }
    return k + '</Document></kml>\n';
  }
  function corridorKml(name, corridorRings, corNM){
    let k = head(name) + style('corr', '#ff7a1a', 'ff', 2.5, null);
    k += `<Placemark><name>${tx('Corridor', 'Corredor')} ${corNM} NM</name><description><![CDATA[${ES ? `${corNM} NM a cada lado de la ruta. NO APTO PARA NAVEGACIÓN.` : `${corNM} NM either side of the route. NOT FOR NAVIGATION.`}]]></description><styleUrl>#corr</styleUrl><MultiGeometry>${corridorRings.map(r => dashPath(r, 1.5 * NM_M, 1 * NM_M).map(LS).join('')).join('')}</MultiGeometry></Placemark>\n`;
    return k + '</Document></kml>\n';
  }
  function airstripsKml(name, items, opt){
    let k = head(name) + lbl + style('cl', '#ffffff', 'ff', 1, null) + style('patcase', '#101820', 'c0', 5, null) + style('pat', PAT_COLOR, 'ff', 2, null) + style('viscase', '#101820', 'c0', 6, null) + style('vis', VIS_COLOR, 'ff', 3, null)
      + `<Style id="tpa">${ico('blue', 0.6)}<LabelStyle><color>ffffffff</color><scale>0.9</scale></LabelStyle></Style>`
      + `<Style id="visfix">${ico('amber', 0.6)}<LabelStyle><color>${kmlColor(VIS_COLOR, 'ff')}</color><scale>0.85</scale></LabelStyle></Style>`
      + `<Style id="viswarn">${ico('red', 0.75)}<LabelStyle><color>${kmlColor('#e0705f', 'ff')}</color><scale>0.85</scale></LabelStyle></Style>\n`;
    Object.entries(SURF).forEach(([s, hex]) => { k += style('rw_' + s, '#ffffff', 'ff', 1.5, hex, 'ff'); });
    const withRw = items.filter(x => x.rw);
    if (opt.runways){
      k += `<Folder><name>${tx('Runways', 'Pistas')}</name>`;
      withRw.forEach(({ r, rw, wp }) => {
        const b = brg(rw.a, rw.b), w = rw.width / 2, poly = [dest(rw.a, b - 90, w), dest(rw.b, b - 90, w), dest(rw.b, b + 90, w), dest(rw.a, b + 90, w)]; poly.push(poly[0]);
        const nm = `${wp} RWY ${rw.labA || ''}/${rw.labB || ''}${rw.labEst ? ' (est.)' : ''}`;
        k += `<Placemark><name>${esc(nm)}</name><description><![CDATA[${esc(r.name)}: ${esc(rw.src)}. ${tx('NOT FOR NAVIGATION.', 'NO APTA PARA NAVEGACIÓN.')}]]></description><styleUrl>#rw_${surfCat(r.surf) || 'unknown'}</styleUrl><Polygon><outerBoundaryIs><LinearRing><coordinates>${C5(poly)}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`;
        k += `<Placemark><name>${esc(nm)} ${tx('centerline', 'eje')}</name><styleUrl>#cl</styleUrl>${LS([rw.a, rw.b])}</Placemark>`;
        if (rw.labA) k += `<Placemark><name>${esc(rw.labA)}</name><styleUrl>#lbl</styleUrl><Point><coordinates>${C5([dest(rw.a, b + 180, 40)])}</coordinates></Point></Placemark>`;
        if (rw.labB) k += `<Placemark><name>${esc(rw.labB)}</name><styleUrl>#lbl</styleUrl><Point><coordinates>${C5([dest(rw.b, b, 40)])}</coordinates></Point></Placemark>`;
      });
      k += '</Folder>\n';
    }
    if (opt.patterns){
      k += `<Folder><name>${tx('Traffic patterns', 'Circuitos de tránsito')}</name>`;
      withRw.forEach(x => { const { r, rw, wp } = x;
        const tpa = tpaFt(r);
        const om = patOmitted(rw, x.pat); if (om.length) k += `<Placemark><name>${esc(wp + ' ' + tx('patterns left out', 'circuitos omitidos'))}</name><description><![CDATA[${esc(om.join('; '))}. ${tx('Pattern terrain check (terrain model). NOT FOR NAVIGATION.', 'Revisión de terreno del circuito (modelo de terreno). NO APTO PARA NAVEGACIÓN.')}]]></description></Placemark>`;
        patterns(rw, x.pat).forEach(P => {
          const geom = [...P.lines.flatMap(l => dashes(l, 150, 100)), ...P.arrows.map(a => arrow(a)), ].map(LS).join('');   // v0.13: midfield dot = filled light-blue icon on the TPA point, not a hollow ring (Wayne)
          // v0.14: dark casing under the light-blue dashes for contrast on light map bases (Wayne)
          k += `<Placemark><name>${esc(wp + ' ' + P.name)}</name><styleUrl>#patcase</styleUrl><MultiGeometry>${geom}</MultiGeometry></Placemark>`;
          k += `<Placemark><name>${esc(wp + ' ' + P.name)}</name><description><![CDATA[${ES ? `${esc(P.name)}, ancho del circuito ${PAT_W} NM, viraje a final a ${Math.round(1.33 * PAT_W * 100) / 100} NM del umbral; punto al través de la mitad de la pista. ${tpa != null ? `Altitud de circuito (TPA) supuesta 1,000 ft AGL ≈ ${tpa.toLocaleString('en-US')} ft MSL` : 'La AFAC no da elevación'}. La AFAC no publica el sentido del circuito. NO APTO PARA NAVEGACIÓN.`
            : `${esc(P.name)}, pattern width ${PAT_W} NM, base-to-final turn ${Math.round(1.33 * PAT_W * 100) / 100} NM from the threshold; dot abeam midfield. ${tpa != null ? `TPA assumed 1,000 ft AGL ≈ ${tpa.toLocaleString('en-US')} ft MSL` : 'AFAC gives no elevation'}. AFAC publishes no pattern direction. NOT FOR NAVIGATION.`}]]></description><styleUrl>#pat</styleUrl><MultiGeometry>${geom}</MultiGeometry></Placemark>`;
          P.dots.forEach(d => { if (tpa == null) k += `<Placemark><name></name><styleUrl>#tpa</styleUrl><Point><coordinates>${C5([d])}</coordinates></Point></Placemark>`; });
          if (tpa != null) P.dots.forEach(d => { k += `<Placemark><name>TPA ${tpa.toLocaleString('en-US')}'</name><styleUrl>#tpa</styleUrl><Point><coordinates>${C5([d])}</coordinates></Point></Placemark>`; });
        });
      });
      k += '</Folder>\n';
    }
    if (opt.visuals){
      k += `<Folder><name>${tx('Visual approaches (advisory)', 'Aproximaciones visuales (orientativas)')}</name><description><![CDATA[${esc(VIS_CAUTION)}]]></description>`;
      withRw.filter(x => x.vis).forEach(({ rw, wp, vis }) => vis.filter(e => e.len).forEach(e => {
        const ah = dest(e.out, e.crs, 0.2 * NM_M), nm = `${wp} RWY ${e.id}${rw.labEst ? ' (est.)' : ''} ${tx('visual (advisory)', 'visual (orientativa)')}`;
        const geom = [...dashes([e.thr, e.out], 400, 220), [dest(ah, e.crs + 150, 160), ah, dest(ah, e.crs - 150, 160)]].map(LS).join('');
        const ntx = visNearText(e).length ? `<br>${visNearText(e).join('<br>')}` : '';   // v0.24
        const wtx = e.warn ? (ES ? ` TERRENO A MENOS DE ${Math.round(e.warn.c / 10) * 10} FT DEBAJO DE LA TRAYECTORIA A ${e.warn.d} NM.` : ` TERRAIN WITHIN ${Math.round(e.warn.c / 10) * 10} FT BELOW THE PATH ${e.warn.d} NM OUT.`) + obsWhy(e.warn, true) : '';
        k += `<Placemark><name>${esc(nm)}</name><styleUrl>#viscase</styleUrl><MultiGeometry>${geom}</MultiGeometry></Placemark>`;   // v0.15: dark casing under the amber (Wayne)
        k += `<Placemark><name>${esc(nm)}</name><description><![CDATA[<b>${esc(nm)}</b><br>${ES ? `Final ${Math.round(e.crs) || 360}° verdadero, 3.00°, TCH 50 ft, ${e.len} NM${e.state === 'cut' ? ' (acortada: terreno más allá)' + obsWhy({ obs: e.penObs }) : ''}.${wtx} Elevación del umbral ${e.thrFt.toLocaleString('en-US')} ft (modelo de terreno).${ntx}` : `Final ${Math.round(e.crs) || 360}° true, 3.00°, TCH 50 ft, ${e.len} NM${e.state === 'cut' ? ' (shortened: terrain beyond)' + obsWhy({ obs: e.penObs }) : ''}.${wtx} Threshold elevation ${e.thrFt.toLocaleString('en-US')} ft (terrain model).${ntx}`}<br><br><b>${esc(VIS_CAUTION)}</b>]]></description><styleUrl>#vis</styleUrl><MultiGeometry>${geom}</MultiGeometry></Placemark>`;
        if (e.warn) k += `<Placemark><name>${esc(`${e.id} ${tx('terrain', 'terreno')} ${e.warn.d}NM`)}</name><description><![CDATA[${ES ? `Terreno a menos de ${Math.round(e.warn.c / 10) * 10} ft debajo de la trayectoria ${esc(nm)}, a ${e.warn.d} NM del umbral (modelo de terreno y obstáculos de la lista de la FAA).${esc(obsWhy(e.warn))}` : `Terrain within ${Math.round(e.warn.c / 10) * 10} ft below the ${esc(nm)} path, ${e.warn.d} NM from the threshold (terrain model and FAA-listed obstacles).${esc(obsWhy(e.warn))}`}<br><br><b>${esc(VIS_CAUTION)}</b>]]></description><styleUrl>#viswarn</styleUrl><Point><coordinates>${C5([e.warn.p])}</coordinates></Point></Placemark>`;
        e.marks.forEach(f => { k += `<Placemark><name>${esc(`${e.id} ${Number.isInteger(f.d) ? f.d : f.d.toFixed(1)}NM ${f.alt.toLocaleString('en-US')}'`)}</name><description><![CDATA[${ES ? `${esc(nm)}: a ${f.d} NM del umbral, ${f.alt.toLocaleString('en-US')} ft MSL (${f.above.toLocaleString('en-US')} ft sobre el umbral).` : `${esc(nm)}: ${f.d} NM from the threshold, ${f.alt.toLocaleString('en-US')} ft MSL (${f.above.toLocaleString('en-US')} ft above the threshold).`}<br><br><b>${esc(VIS_CAUTION)}</b>]]></description><styleUrl>#visfix</styleUrl><Point><coordinates>${C5([f.p])}</coordinates></Point></Placemark>`; });
      }));
      k += '</Folder>\n';
    }
    return k + '</Document></kml>\n';
  }
  function waypointsKml(name, items, edition){
    let k = head(name) + `<Style id="wp"><IconStyle><color>ff23a6f5</color><scale>1.2</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/airports.png</href></Icon></IconStyle><LabelStyle><scale>1.0</scale></LabelStyle></Style>\n`;
    items.forEach(({ r, rw, wp }) => {
      const p = rw ? [(rw.a[0] + rw.b[0]) / 2, (rw.a[1] + rw.b[1]) / 2] : [r.lat, r.lon];
      const d = [`${r.des ? r.des + ' ' : ''}${r.name}, ${[r.muni, r.state].filter(Boolean).join(', ')}`,
        r.elev != null ? `Elev ${ft(r.elev).toLocaleString('en-US')} ft (AFAC)` : tx('Elev not in AFAC list', 'Elev. no está en la lista de la AFAC'),
        (r.rwyArr || []).some(x => /^\d/.test(x)) ? `RWY ${r.rwyArr.map(pad2).join('/')}` : '', r.len ? `${ft(r.len).toLocaleString('en-US')} ft ${r.surf || ''}` : '',
        ES ? `Permiso AFAC: ${r.status || 'no indicado'}${r.terc ? '; abierta a terceros' : '; uso particular'}` : `AFAC permit: ${r.status || 'not listed'}${r.terc ? '; open to third parties' : '; private use'}`,
        ES ? `Waypoint en ${rw ? (rw.pilot ? 'la mitad de los extremos de pista que colocaste' : rw.corrected ? 'la mitad de la pista corregida por GeezerGeek Pilot (revisada)' : rw.starter ? 'la mitad de la pista estimada con las cifras de la AFAC' : 'la mitad de la pista de OpenStreetMap') : 'el punto de referencia de la AFAC'}.` : `Waypoint at ${rw ? (rw.pilot ? 'the midpoint of the runway ends you placed' : rw.corrected ? "the midpoint of GeezerGeek Pilot's corrected runway (reviewed)" : rw.starter ? 'the midpoint of the runway estimated from AFAC figures' : 'the midpoint of the OpenStreetMap runway') : "AFAC's reference point"}.`,
        ES ? `Fuente: lista de la AFAC (edición ${edition}). Planeación de pistas de emergencia en México. NO APTO PARA NAVEGACIÓN.` : `Source: AFAC list (${edition} edition). Planning Emergency Airstrips in Mexico. NOT FOR NAVIGATION.`].filter(Boolean).join('. ');
      k += `<Placemark><name>${esc(wp)}</name><styleUrl>#wp</styleUrl><description>${esc(d)}</description><Point><coordinates>${p[1].toFixed(6)},${p[0].toFixed(6)},${r.elev != null ? r.elev : 0}</coordinates></Point></Placemark>\n`;
    });
    return k + '</Document></kml>\n';
  }
  // v0.8: each waypoint's AFAC record as a one-page PDF in navdata/ (<wp>AFAC record.pdf), as Mexican Airstrips v0.66+ does for
  // <code>_AFAC — ForeFlight lists PDFs attached to pack waypoints and opens them from the waypoint (Wayne, 23-Nov-2026).
  // The PDF writer below is copied from Mexican Airstrips v0.94 (ASCII-only, Helvetica, WinAnsi) — keep the two in step.
  const fmtD = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? `${m[3]}-${(ES ? MESES : MONTHS)[+m[2] - 1]}-${m[1]}` : (iso || '-'); };
  const card8 = b => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((b % 360) + 360) % 360 / 45) % 8];
  function recordRows(x, a){
    const r = x.r.rec || {}, rw = x.rw, en = a.trEn || (v => v), dll = p => `${p[0].toFixed(6)}, ${p[1].toFixed(6)}`;
    const both = v => !v ? '-' : ES ? String(v) : en(v).toUpperCase() !== String(v).toUpperCase() ? `${en(v)} (${v})` : String(v);   // v0.19: Spanish record = AFAC's own words
    const w = rw ? [(rw.a[0] + rw.b[0]) / 2, (rw.a[1] + rw.b[1]) / 2] : [x.r.lat, x.r.lon], ref = [x.r.lat, x.r.lon];
    const wsrc = ES ? (rw ? (rw.pilot ? 'mitad de los extremos de pista que colocaste' : rw.corrected ? 'mitad de la pista corregida por GeezerGeek Pilot (revisada)' : rw.starter ? 'mitad de la pista estimada con las cifras de la AFAC' : 'mitad de la pista de OpenStreetMap') : 'punto de referencia de la AFAC')
      : rw ? (rw.pilot ? 'midpoint of the runway ends you placed' : rw.corrected ? "midpoint of GeezerGeek Pilot's corrected runway (reviewed)" : rw.starter ? 'midpoint of the runway estimated from AFAC figures' : 'midpoint of the OpenStreetMap runway') : 'AFAC reference point';
    const rwy = (r.rwy || []).filter(v => /^\d/.test(v));
    const tpa = r.elev_m != null ? Math.round((ft(r.elev_m) + 1000) / 10) * 10 : null;
    const route = x.r.along != null ? (ES ? `NM ${Math.round(x.r.along)} de ${a.W.map(p => p.code).join(' ')}, ${x.r.xt < 0.5 ? 'sobre el curso' : x.r.xt.toFixed(0) + ' NM a la ' + (x.r.side === 'L' ? 'izquierda' : 'derecha') + ' del curso'}`
      : `${Math.round(x.r.along)} NM along ${a.W.map(p => p.code).join(' ')}, ${x.r.xt < 0.5 ? 'on course' : x.r.xt.toFixed(0) + ' NM ' + (x.r.side === 'L' ? 'left' : 'right') + ' of course'}`) : '';
    const C8ES = { N:'N', NE:'NE', E:'E', SE:'SE', S:'S', SW:'SO', W:'O', NW:'NO' };
    return [
      [tx('Airstrip', 'Pista'), (r.des ? r.des + ' - ' : '') + (r.name || x.r.name)],
      [tx('Location', 'Ubicación'), [r.muni, r.state].filter(Boolean).join(', ') + tx(', Mexico', ', México')],
      ['Waypoint', `${x.wp}  ${dll(w)}  (${wsrc})`],
      route ? [tx('On the route', 'En la ruta'), route] : null,
      [tx('AFAC ref. point', 'Punto ref. AFAC'), r.lat != null ? `${dll(ref)}${r.datum ? ' (' + r.datum + ')' : ''}${rw ? (ES ? `, a ${Math.round(dist(w, ref)).toLocaleString('en-US')} m al ${C8ES[card8(brg(w, ref))]} del waypoint` : `, ${Math.round(dist(w, ref)).toLocaleString('en-US')} m ${card8(brg(w, ref))} of the waypoint`) : ''}` : tx('none listed', 'no indicado')],
      [tx('Elevation', 'Elevación'), r.elev_m != null ? `${ft(r.elev_m).toLocaleString('en-US')} ft (${r.elev_m} m)` : tx('not in AFAC\'s list', 'no está en la lista de la AFAC')],
      [tx('TPA', 'Alt. circuito'), tpa != null ? `${tpa.toLocaleString('en-US')} ft ${tx('(assumed 1,000 ft above field; AFAC publishes none)', '(supuesta 1,000 ft sobre el campo; la AFAC no publica una)')}` : '-'],
      [tx('Runway', 'Pista (RWY)'), rwy.length ? `${rwy.map(pad2).join('/')}${r.len_m ? `, ${r.len_m.toLocaleString('en-US')} x ${r.wid_m ?? '?'} m (${ft(r.len_m).toLocaleString('en-US')} x ${r.wid_m ? ft(r.wid_m) : '?'} ft)` : ''}` : (r.len_m ? `${r.len_m.toLocaleString('en-US')} x ${r.wid_m ?? '?'} m (${ft(r.len_m).toLocaleString('en-US')} ft)` : '-')],
      [tx('Surface', 'Superficie'), both(r.surf)],
      [tx('Operation', 'Operación'), both(r.ops)],
      [tx('Service', 'Servicio'), both(r.svc)],
      [tx('Permit', 'Permiso'), `${r.file || '-'}, ${both(r.status)}${r.expires ? tx(', expires ', ', vence ') + fmtD(r.expires) : ''}`],
      [tx('Coordinating apt.', 'Aerop. coordinador'), r.coord_apt || '-'],
      ['', ''],
      [tx('Source', 'Fuente'), ES ? `Lista "Aeródromos y helipuertos" de la AFAC (gob.mx, edición ${a.edition || 'vigente'}). Gracias a airports.robrc.net.` : `AFAC "Aerodromos y helipuertos" list (gob.mx, ${a.edition || 'current'} edition). With thanks to airports.robrc.net.`],
      [tx('Built', 'Creado'), ES ? `${today()} con Planeación de pistas de emergencia en México de GeezerGeek Pilot, emergency-airstrips-mexico.netlify.app` : `${today()} with GeezerGeek Pilot Planning Emergency Airstrips in Mexico, emergency-airstrips-mexico.netlify.app`],
      [tx('Snapshot', 'Vigencia'), ES ? `Edición ${a.edition || 'vigente'} de la AFAC a la fecha de creación; no se actualiza después de instalarlo. Vuelve a crearlo antes de cada viaje.` : `AFAC's ${a.edition || 'current'} edition as of the build date; not updated after installing. Rebuild before each trip.`],
      ['', tx('NOT FOR NAVIGATION.', 'NO APTO PARA NAVEGACIÓN.')],
    ].filter(Boolean);
  }
  function recordPdf(wp, rows){
    const W = 420, FS = 11, LEAD = 15, X1 = 20, X2 = 132;
    const wpt = t => Array.from(t).reduce((a, ch) => a + (/[A-Z0-9]/.test(ch) ? 0.68 : /[a-z]/.test(ch) ? 0.52 : 0.32), 0) * FS;   // rough Helvetica widths
    const wrap = t => { const out = []; let line = ''; for (const word of String(t).split(/\s+/)){ if (line && wpt(line + ' ' + word) > W - X2 - 14){ out.push(line); line = word; } else line = line ? line + ' ' + word : word; } out.push(line); return out; };
    const pdfStr = t => '(' + Array.from(String(t).normalize('NFC')).map(ch => {
      const c = ch.charCodeAt(0);
      if (ch === '(' || ch === ')' || ch === '\\') return '\\' + ch;
      if (c >= 32 && c < 127) return ch;
      if (c >= 160 && c <= 255) return '\\' + c.toString(8);
      return ch === '—' || ch === '–' ? '-' : ch === '≈' ? '~' : '?';
    }).join('') + ')';
    const lines = [];
    lines.push({ x: X1, t: `${wp} - ${tx('AFAC record', 'registro AFAC')}`, bold: true, size: 14 });
    lines.push({ gap: 6 });
    rows.forEach(([k, v]) => { wrap(v).forEach((l, i) => lines.push({ k: i ? '' : k, t: l })); });
    const H = 40 + lines.reduce((a, l) => a + (l.gap || (l.size ? 20 : LEAD)), 0);
    let y = H - 30, ops = [];
    for (const l of lines){
      if (l.gap){ y -= l.gap; continue; }
      if (l.size){ ops.push(`BT /F2 ${l.size} Tf ${l.x} ${y} Td ${pdfStr(l.t)} Tj ET`); y -= 20; continue; }
      if (l.k) ops.push(`BT /F2 ${FS} Tf ${X1} ${y} Td ${pdfStr(l.k)} Tj ET`);
      ops.push(`BT /F1 ${FS} Tf ${X2} ${y} Td ${pdfStr(l.t)} Tj ET`);
      y -= LEAD;
    }
    const content = ops.join('\n');
    const objs = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${Math.ceil(H)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ];
    let pdf = '%PDF-1.4\n', offs = [];
    objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return pdf;
  }
  // <designator>_EMG (Mexican Airstrips uses _AFAC, so both packs can be installed together); no designator: letters of the name
  function wpName(r, used){
    let w = r.des ? norm(r.des).replace(/[^A-Z0-9]/g, '') : norm(r.name).replace(/[^A-Z0-9]+/g, '').slice(0, 8);
    if (!/[A-Z]/.test(w)) w = 'X' + w;
    w += '_EMG'; let n = w, i = 2; while (used.has(n)) n = w.replace('_EMG', i++ + '_EMG'); used.add(n); return n;
  }
  const stamp = () => { const d = new Date(Date.now() - 60000), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`; };
  async function b64deflate(text){
    const cs = new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const bytes = new Uint8Array(await new Response(cs).arrayBuffer());
    let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  // build({ W, corridorRings, corridor, airstrips:[records], opt:{route, waypoints, runways, patterns, visuals}, edition, progress(text) })
  // → { url, name, abbr, notes:[…], counts }
  async function build(a){
    ES = !!a.es; VIS_CAUTION = ES ? VIS_CAUTION_ES : VIS_CAUTION_EN;
    const opt = a.opt, codes = a.W.map(w => w.code.replace(/[^A-Z0-9]/gi, '').toUpperCase());
    const abbr = ('EMG_' + codes[0] + '_' + codes[codes.length - 1]).slice(0, 30);
    const title = (ES ? `${codes.join('-')} pistas de emergencia` : `${codes.join('-')} emergency airstrips`).slice(0, 60);
    const used = new Set(), items = a.airstrips.map(r => ({ r, wp: wpName(r, used) }));
    const notes = []; let est = 0, noRw = 0, visFail = 0;
    if (opt.runways || opt.patterns || opt.visuals || opt.waypoints){
      for (let i = 0; i < items.length; i++){
        a.progress(ES ? `Pistas: ${i + 1} de ${items.length} (${items[i].wp})…` : `Runways: ${i + 1} of ${items.length} (${items[i].wp})…`);
        items[i].rw = await runwayFor(items[i].r);
        if (!items[i].rw) noRw++; else if (items[i].rw.starter) est++;
      }
    }
    if (opt.visuals){
      for (let i = 0; i < items.length; i++){
        if (!items[i].rw) continue;
        a.progress(ES ? `Revisión de terreno para las aproximaciones visuales: ${i + 1} de ${items.length}…` : `Terrain check for the visual approaches: ${i + 1} of ${items.length}…`);
        try { items[i].vis = await visuals(items[i].rw); } catch (e){ visFail++; }
      }
    }
    let patFail = 0, patOm = 0;
    if (opt.patterns){
      for (let i = 0; i < items.length; i++){
        if (!items[i].rw) continue;
        a.progress(ES ? `Revisión de terreno para los circuitos: ${i + 1} de ${items.length}…` : `Terrain check for the traffic patterns: ${i + 1} of ${items.length}…`);
        try { items[i].pat = await patCheck(items[i].rw, items[i].r); patOm += Object.values(items[i].pat).filter(v => !v.ok).length; } catch (e){ patFail++; }
      }
    }
    const pl = (n, s, p) => n > 1 ? p : s;
    if (patOm) notes.push(ES ? `${patOm} ${pl(patOm, 'circuito', 'circuitos')} (por pista y sentido) ${pl(patOm, 'quedó fuera', 'quedaron fuera')} del paquete: ${pl(patOm, 'pasa', 'pasan')} a menos de ${PAT_CLR_FT} ft del terreno (en el paquete se dice cuál y por qué).` : `${patOm} traffic pattern${patOm > 1 ? 's' : ''} (by runway end and side) left out of the pack: within ${PAT_CLR_FT} ft of terrain (the pack says which and why).`);
    if (patFail) notes.push(ES ? `No cargaron los datos de terreno para los circuitos de ${patFail} ${pl(patFail, 'pista', 'pistas')}: sus circuitos van sin revisar.` : `Terrain data didn't load for ${patFail} airstrip${patFail > 1 ? 's' : ''}' patterns: those patterns are unchecked.`);
    if (est) notes.push(ES ? `${est} ${pl(est, 'pista estimada', 'pistas estimadas')} con las cifras de la AFAC (sin pista en OpenStreetMap): ${pl(est, 'puede quedar', 'pueden quedar')} fuera de la pista real.` : `${est} runway${est > 1 ? 's' : ''} estimated from AFAC's figures (no OpenStreetMap runway): may sit off the real airstrip.`);
    if (noRw) notes.push(ES ? `${noRw} ${pl(noRw, 'pista no tiene', 'pistas no tienen')} números ni longitud de pista en la lista de la AFAC, así que solo se manda el waypoint.` : `${noRw} airstrip${noRw > 1 ? 's have' : ' has'} no runway numbers or length in AFAC's list, so only the waypoint is sent.`);
    if (visFail) notes.push(ES ? `No cargaron los datos de terreno de ${visFail} ${pl(visFail, 'pista', 'pistas')}, así que no hay aproximaciones visuales para ${pl(visFail, 'ella', 'ellas')} (la revisión de terreno no se puede omitir).` : `Terrain data didn't load for ${visFail} airstrip${visFail > 1 ? 's' : ''}, so no visual approaches for ${visFail > 1 ? 'them' : 'it'} (the terrain check can't be skipped).`);
    const files = { [`${abbr}/manifest.json`]: JSON.stringify({ name: title, abbreviation: abbr, version: 1, effectiveDate: stamp(), organizationName: 'GeezerGeek Pilot Planning Emergency Airstrips in Mexico' }, null, 1) };
    if (opt.route) files[`${abbr}/layers/${abbr} Route.kml`] = routeKml(`${abbr} Route`, a.W, a);
    if (opt.corridor && a.corridorRings && a.corridorRings.length) files[`${abbr}/layers/${abbr} Corridor.kml`] = corridorKml(`${abbr} Corridor`, a.corridorRings, a.corridor);
    if ((opt.runways || opt.patterns || opt.visuals) && items.some(x => x.rw)) files[`${abbr}/layers/${abbr} Airstrips.kml`] = airstripsKml(`${abbr} Airstrips`, items, opt);
    if (opt.waypoints && items.length) files[`${abbr}/navdata/${abbr} Waypoints.kml`] = waypointsKml(`${abbr} Waypoints`, items, a.edition);
    if (opt.waypoints) items.forEach(x => { if (x.r.rec) files[`${abbr}/navdata/${x.wp}AFAC record.pdf`] = recordPdf(x.wp, recordRows(x, a)); });
    if (Object.keys(files).length < 2) throw new Error(tx('Nothing to send: tick at least one item.', 'Nada que mandar: marca al menos una opción.'));
    a.progress(tx('Building the pack…', 'Creando el paquete…'));
    const d = await b64deflate(JSON.stringify(files));
    if (d.length > 300000) throw new Error(tx('The pack is too big. Narrow the corridor, untick some airstrips or leave out the patterns or visual approaches.', 'El paquete es demasiado grande. Angosta el corredor, desmarca algunas pistas o quita los circuitos o las aproximaciones visuales.'));
    const res = await fetch('/.netlify/functions/pack', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: d });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.id) throw new Error(j.error || tx('The pack server didn\'t answer (HTTP ', 'El servidor de paquetes no respondió (HTTP ') + res.status + ').');
    return { url: `${location.origin}/.netlify/functions/pack/${j.id}/${abbr}.zip`, abbr, title, notes, wps: items.map(x => x.wp), built: today() };
  }

  // VIS_CAUTION for the page's caution pop-up, in the page's language
  window.FF = { build, get VIS_CAUTION(){ return window.ggpLang && window.ggpLang.es ? VIS_CAUTION_ES : VIS_CAUTION_EN; } };
})();
