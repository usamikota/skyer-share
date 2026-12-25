/* 若桜鉄道 出没予測システム — 画面の描画 */
(function () {
  'use strict';
  var C = window.WakasaCore, CFG = window.WAKASA_CONFIG || {}, TRACK = window.WAKASA_TRACK;
  var $ = function (id) { return document.getElementById(id); };
  var COLORS = { collision: '#d7263d', sighting: '#f59e0b', patrol: '#1d6fd6' };
  var TYPE_JA = { collision: '衝突', sighting: '鹿確認', patrol: '巡回での検知' };
  var RAMP = ['#f3eefb', '#d9c8f3', '#b99be6', '#9467d6', '#6d3fbf', '#4a2392', '#2e1065'];

  // ---------- 表示モード ----------
  var qs = new URLSearchParams(location.search);
  var EDIT = !!CFG.ALLOW_EDIT && qs.get(CFG.EDIT_PARAM || 'edit') === '1';
  document.body.classList.toggle('edit', EDIT);

  // ---------- 端末内の保存 ----------
  var LS = { events: 'wakasa.v1.events', patrols: 'wakasa.v1.patrols', env: 'wakasa.v1.env', params: 'wakasa.v1.params' };
  function load(k, fallback) {
    try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? fallback : v; } catch (e) { return fallback; }
  }
  function save(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; }
    catch (e) { alert('この端末に保存できませんでした（ブラウザの設定で保存が止められている可能性があります）。'); return false; }
  }
  var st = {
    userRaw: load(LS.events, []), patrols: load(LS.patrols, []), env: load(LS.env, []),
    params: load(LS.params, null)
  };
  if (!Array.isArray(st.userRaw)) st.userRaw = [];
  if (!Array.isArray(st.patrols)) st.patrols = [];
  if (!Array.isArray(st.env)) st.env = [];

  var base = C.eventsFromCsv(window.WAKASA_EVENTS_CSV || '', 'base').events;
  var events, sum, model, charts = {};

  function zoneSectionName(zid) { return zid === 'A' ? '丹比〜若桜' : ''; }
  function allEvents() {
    var user = st.userRaw.map(function (o, i) { return C.normalizeEvent(o, 'local', i + 1); });
    var pat = [];
    st.patrols.forEach(function (p, i) {
      if (!(+p.count > 0)) return;
      pat.push(C.normalizeEvent({ sheet: '巡回', date_raw: p.date, time: p.time || '', section: zoneSectionName(p.zone), kilo: p.km, cause: '鹿' }, 'patrol', i + 1));
    });
    return base.concat(user, pat);
  }

  // ---------- 小道具 ----------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pct(a, b) { return b ? Math.round(a / b * 100) : 0; }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function todayStr() { var d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function dateJa(e) { return (e.y != null ? e.y + '年' : '年不明 ') + (e.m != null ? e.m + '月' + e.d + '日' : ''); }
  function timeJa(e) { return e.hour != null ? e.hour + ':' + pad2(e.minute) : '時刻の記録なし'; }
  function rampColor(v) { // v: 0〜1
    if (v <= 0) return RAMP[0];
    return v >= 0.85 ? RAMP[6] : v >= 0.7 ? RAMP[5] : v >= 0.5 ? RAMP[4] : v >= 0.3 ? RAMP[3] : v >= 0.15 ? RAMP[2] : RAMP[1];
  }
  function rampText(v) { return v >= 0.3 ? '#fff' : '#0b1712'; }
  function download(name, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function tableHtml(head, rows) {
    return '<table class="plain"><thead><tr>' + head.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (r) { return '<tr>' + r.map(function (c, i) { return '<td' + (i ? ' class="r"' : '') + '>' + esc(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>';
  }
  function hasPatrolEvents() { return sum.byType.patrol > 0; }

  // ---------- 線路上の位置 ----------
  var LINE = TRACK.line, TRACK_LEN = TRACK.length_m;
  function alongOfKm(km) { return km / C.LINE_KM * TRACK_LEN; }
  function posAt(along) {
    var lo = 0, hi = LINE.length - 1, mid;
    if (along <= LINE[0][2]) { lo = 0; hi = 1; }
    else if (along >= LINE[hi][2]) { lo = hi - 1; }
    else { while (hi - lo > 1) { mid = (lo + hi) >> 1; if (LINE[mid][2] <= along) lo = mid; else hi = mid; } }
    var a = LINE[lo], b = LINE[lo + 1] || LINE[hi];
    var t = Math.max(0, Math.min(1, (along - a[2]) / ((b[2] - a[2]) || 1)));
    var lat = a[0] + (b[0] - a[0]) * t, lon = a[1] + (b[1] - a[1]) * t;
    var dx = (b[1] - a[1]) * 111320 * Math.cos(lat * Math.PI / 180), dy = (b[0] - a[0]) * 110540;
    var n = Math.sqrt(dx * dx + dy * dy) || 1;
    return { lat: lat, lon: lon, dx: dx / n, dy: dy / n };
  }
  function offsetPos(p, right) { // right: 進行方向（郡家→若桜）の右へ何mずらすか
    return [p.lat + (-p.dx) * right / 110540, p.lon + p.dy * right / (111320 * Math.cos(p.lat * Math.PI / 180))];
  }
  function segLatLngs(kmFrom, kmTo) {
    var a = alongOfKm(kmFrom), b = alongOfKm(kmTo), pts = [], p = posAt(a), i;
    pts.push([p.lat, p.lon]);
    for (i = 0; i < LINE.length; i++) if (LINE[i][2] > a && LINE[i][2] < b) pts.push([LINE[i][0], LINE[i][1]]);
    p = posAt(b); pts.push([p.lat, p.lon]);
    return pts;
  }

  // ---------- 1. 概要（数字のタイル） ----------
  function renderKpis() {
    var colSp = {}; events.forEach(function (e) { if (e.type === 'collision') colSp[e.species] = (colSp[e.species] || 0) + 1; });
    var dated = events.filter(function (e) { return e.y != null && e.m != null; }).map(function (e) { return e.y * 100 + e.m; }).sort(function (a, b) { return a - b; });
    var period = dated.length ? Math.floor(dated[0] / 100) + '年' + (dated[0] % 100) + '月〜' + Math.floor(dated[dated.length - 1] / 100) + '年' + (dated[dated.length - 1] % 100) + '月' : '';
    var topMesh = 0, topCol = 0;
    sum.byMesh.forEach(function (m, i) { if (m.total > sum.byMesh[topMesh].total) topMesh = i; if (m.collision > sum.byMesh[topCol].collision) topCol = i; });
    var topSec = 0; sum.bySection.forEach(function (s, i) { if (s.total > sum.bySection[topSec].total) topSec = i; });
    var eve = sum.byHour[19].total + sum.byHour[20].total + sum.byHour[21].total + sum.byHour[22].total;
    var tiles = [
      { cls: '', label: '記録の総数', val: sum.total, unit: '件', sub: period },
      { cls: 'col', label: '衝突', val: sum.byType.collision, unit: '件', sub: Object.keys(colSp).map(function (k) { return k + ' ' + colSp[k]; }).join('・') },
      { cls: 'sig', label: '鹿確認（線路付近での目撃）', val: sum.byType.sighting, unit: '件', sub: '衝突には至らなかった記録' },
      { cls: '', label: '16km台に集中', val: sum.km16, unit: '件', sub: '全体の' + pct(sum.km16, sum.total) + '%' },
      { cls: '', label: '最多の駅間　' + sum.bySection[topSec].name, val: sum.bySection[topSec].total, unit: '件', sub: '全体の' + pct(sum.bySection[topSec].total, sum.total) + '%（8駅間のうち）' },
      { cls: '', label: '最多の時間帯　' + sum.maxHour + '時台', val: sum.byHour[sum.maxHour].total, unit: '件', sub: '時刻が分かる' + sum.timeKnown + '件のうち。19〜22時台で' + eve + '件' },
      { cls: '', label: '最多の100m　' + C.meshLabel(topMesh), val: sum.byMesh[topMesh].total, unit: '件', sub: '衝突と鹿確認の合計' },
      { cls: 'col', label: '衝突が最多の100m　' + C.meshLabel(topCol), val: sum.byMesh[topCol].collision, unit: '件', sub: '衝突のみ' }
    ];
    $('kpis').innerHTML = tiles.map(function (t) {
      return '<div class="kpi ' + t.cls + '"><p class="k-label">' + esc(t.label) + '</p><p class="k-val">' + t.val + '<small>' + t.unit + '</small></p><p class="k-sub">' + esc(t.sub) + '</p></div>';
    }).join('');
    var added = events.length - base.length;
    $('kpiNote').innerHTML = '時刻の記録がない' + sum.timeUnknown + '件は、時間帯の集計から除いています。キロ程の記録がない' + sum.kmUnknown + '件は、地図とスコアには入れていません' +
      (sum.positionUnknown === sum.kmUnknown ? '（「位置未確定」として保持）。' : '（駅間名だけ分かる' + sum.sectionOnly + '件は駅間別の集計に入れ、残り' + sum.positionUnknown + '件は「位置未確定」として保持）。') +
      (added > 0 ? '<br><b>この端末で追加した' + added + '件を含みます</b>（元の記録は' + base.length + '件）。' : '');
  }

  // ---------- 2. 地図 ----------
  var map, L_ = window.L, layers = {}, renderer;
  function initMap() {
    if (!L_) { $('leaflet').innerHTML = '<p style="padding:20px">地図の部品を読み込めませんでした。</p>'; return; }
    map = L_.map('leaflet', { scrollWheelZoom: false, zoomSnap: 0.5, maxZoom: 18, minZoom: 10 });
    [['zones', 410], ['heat', 420], ['track', 430], ['events', 450]].forEach(function (pz) { map.createPane(pz[0]).style.zIndex = pz[1]; });
    renderer = L_.canvas({ padding: 0.5, tolerance: 6, pane: 'events' });
    var att = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a> ｜ 線路・駅 © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
    var pale = L_.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', { attribution: att, maxZoom: 18, maxNativeZoom: 18 });
    var std = L_.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png', { attribution: att, maxZoom: 18, maxNativeZoom: 18 });
    var photo = L_.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg', { attribution: att, maxZoom: 18, maxNativeZoom: 18 });
    pale.addTo(map);
    ['zones', 'track', 'heat', 'km', 'stations', 'sighting', 'collision', 'patrol'].forEach(function (k) { layers[k] = L_.layerGroup(); });
    ['zones', 'track', 'heat', 'stations', 'sighting', 'collision', 'patrol'].forEach(function (k) { layers[k].addTo(map); });
    var overlays = {};
    overlays['<span style="color:' + COLORS.collision + '">●</span> 衝突'] = layers.collision;
    overlays['<span style="color:' + COLORS.sighting + '">●</span> 鹿確認'] = layers.sighting;
    overlays['記録の集まり（100m）'] = layers.heat;
    overlays['巡回の拠点'] = layers.zones;
    overlays['駅'] = layers.stations;
    overlays['キロ程（1kmごと）'] = layers.km;
    L_.control.layers({ '淡色地図': pale, '標準地図': std, '写真': photo }, overlays, { collapsed: window.innerWidth < 900 }).addTo(map);
    L_.control.scale({ imperial: false }).addTo(map);

    // 線路
    var all = LINE.map(function (p) { return [p[0], p[1]]; });
    L_.polyline(all, { pane: 'zones', color: '#fff', weight: 8, opacity: 0.9, interactive: false }).addTo(layers.track);
    L_.polyline(all, { pane: 'track', color: '#0b1712', weight: 3, opacity: 1, interactive: false }).addTo(layers.track);
    // 駅
    TRACK.stations.forEach(function (s) {
      L_.circleMarker([s.lat, s.lon], { radius: 7, color: '#0b1712', weight: 3, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(layers.stations);
      L_.marker([s.lat, s.lon], { interactive: false, icon: L_.divIcon({ className: '', iconSize: [0, 0], iconAnchor: [-10, 30], html: '<div class="st-label">' + esc(s.name) + '<small>' + s.km.toFixed(1) + 'km</small></div>' }) }).addTo(layers.stations);
    });
    // キロ程
    for (var k = 1; k <= 19; k++) {
      var p = posAt(alongOfKm(k));
      L_.circleMarker([p.lat, p.lon], { pane: 'track', radius: 3, color: '#0b1712', weight: 0, fillColor: '#0b1712', fillOpacity: 1, interactive: false }).addTo(layers.km);
      L_.marker([p.lat, p.lon], { interactive: false, icon: L_.divIcon({ className: '', iconSize: [0, 0], iconAnchor: [14, -6], html: '<div class="km-label">' + k + 'k</div>' }) }).addTo(layers.km);
    }
    // 拠点
    C.ZONES.forEach(function (z) {
      var pts = segLatLngs(z.from, z.to);
      L_.polyline(pts, { pane: 'zones', color: '#046c41', weight: 34, opacity: 0.35, lineCap: 'round', interactive: false }).addTo(layers.zones);
      L_.polyline(pts, { pane: 'zones', color: '#02fa8a', weight: 28, opacity: 0.55, lineCap: 'round', interactive: false }).addTo(layers.zones);
      var mid = posAt(alongOfKm((z.from + z.to) / 2));
      L_.marker(offsetPos(mid, 0), { interactive: false, icon: L_.divIcon({ className: '', iconSize: [0, 0], iconAnchor: [60, 58], html: '<div class="zone-label" style="white-space:nowrap">' + esc(z.name + '｜' + z.freq) + '</div>' }) }).addTo(layers.zones);
    });

    map.on('zoomend', function () {
      drawEvents();
      map.getContainer().classList.toggle('zoom-low', map.getZoom() < 12.5);
      if (map.getZoom() >= 13.5) { if (!map.hasLayer(layers.km)) layers.km.addTo(map); }
    });
    map.on('click', function () { map.scrollWheelZoom.enable(); });
    map.on('mouseout', function () { map.scrollWheelZoom.disable(); });

    document.querySelectorAll('.btns button').forEach(function (b) {
      b.addEventListener('click', function () {
        document.querySelectorAll('.btns button').forEach(function (x) { x.classList.toggle('on', x === b); });
        setView(b.getAttribute('data-view'));
      });
    });
    setView('all');
  }
  function setView(v) {
    if (!map) return;
    var pts = v === 'A' ? segLatLngs(15.6, 17.0) : v === 'B' ? segLatLngs(4.7, 9.3) : LINE.map(function (p) { return [p[0], p[1]]; });
    map.fitBounds(L_.latLngBounds(pts), { padding: [30, 30] });
  }
  function drawHeat() {
    if (!map) return;
    layers.heat.clearLayers();
    for (var i = 0; i < C.MESH_COUNT; i++) {
      var v = model.placePatrol[i];
      if (v <= 0) continue;
      var z = C.zoneOfMesh(i), tip;
      if (z && z.equalize) {
        tip = '<b>' + esc(z.name) + '　' + z.from.toFixed(1) + '〜' + z.to.toFixed(1) + 'km</b><br>記録 ' + C.countInRange(events, z.from, z.to) + '件（区間全体を同じ重みで扱います）';
      } else {
        var m = sum.byMesh[i];
        tip = '<b>' + C.meshLabel(i) + '</b><br>記録 ' + m.total + '件（衝突' + m.collision + '・鹿確認' + m.sighting + (m.patrol ? '・巡回' + m.patrol : '') + '）' + (m.total === 0 ? '<br>隣の100mの記録による値' : '');
      }
      L_.polyline(segLatLngs(i / 10, (i + 1) / 10), { pane: 'heat', color: rampColor(v), weight: 14, opacity: 0.95, lineCap: 'butt' })
        .bindTooltip(tip, { sticky: true }).addTo(layers.heat);
    }
  }
  function drawEvents() {
    if (!map || !events) return;
    ['collision', 'sighting', 'patrol'].forEach(function (k) { layers[k].clearLayers(); });
    var z = map.getZoom(), stack = z >= 14;
    var mpp = 156543.03392 * Math.cos(35.37 * Math.PI / 180) / Math.pow(2, z);
    var r = z >= 15.5 ? 6.5 : z >= 13 ? 5 : 4;
    var stepM = (2 * r + 1) * mpp, baseM = (r + 9) * mpp, seen = {};
    events.forEach(function (e) {
      if (e.km == null) return;
      var side = e.type === 'collision' ? 1 : -1;
      var key = side + '|' + e.km.toFixed(3), n = seen[key] || 0; seen[key] = n + 1;
      var p = posAt(alongOfKm(e.km));
      var ll = stack ? offsetPos(p, side * (baseM + n * stepM)) : [p.lat, p.lon];
      var html = '<b>' + TYPE_JA[e.type] + '</b>（' + esc(e.species) + '）<br>' + esc(dateJa(e)) + '　' + esc(timeJa(e)) + '<br>' +
        e.km.toFixed(3) + 'km（' + esc(C.sectionName(e.secIdx)) + '）' + (e.rawSection ? '<br><span style="font-size:13px">記録の表記：' + esc(e.rawSection) + '</span>' : '');
      L_.circleMarker(ll, { renderer: renderer, radius: r, color: '#fff', weight: 1.5, fillColor: COLORS[e.type], fillOpacity: stack ? 0.95 : 0.75 })
        .bindPopup(html).addTo(layers[e.type]);
    });
    var onMap = events.filter(function (e) { return e.km != null; });
    var cnt = { collision: 0, sighting: 0, patrol: 0 }; onMap.forEach(function (e) { cnt[e.type]++; });
    $('mapNote').innerHTML = '<b>地図上の点：' + onMap.length + '件</b>（衝突' + cnt.collision + '・鹿確認' + cnt.sighting + (cnt.patrol ? '・巡回での検知' + cnt.patrol : '') + '）。' +
      '地図に置いていない記録：' + (events.length - onMap.length) + '件（キロ程の記録がないもの）。合計' + events.length + '件。';
  }

  // ---------- 3. リスクスコア ----------
  function riskMonth() { var v = $('riskDate').value || todayStr(); return +v.slice(5, 7); }
  function renderRisk() {
    var month = riskMonth(), allH = $('riskAllHours').checked, range = $('riskRange').value;
    var hours = []; for (var h = allH ? 0 : 16; h <= 23; h++) hours.push(h);
    var i, meshes = [];
    if (range === 'A') { for (i = 155; i < 175; i++) meshes.push(i); }
    else if (range === 'B') { for (i = 50; i < 90; i++) meshes.push(i); }
    else if (range === 'all') { for (i = 0; i < C.MESH_COUNT; i++) if (model.placePatrol[i] > 0) meshes.push(i); }
    else {
      meshes = model.placePatrol.map(function (v, idx) { return [idx, v]; }).filter(function (x) { return x[1] > 0; })
        .sort(function (a, b) { return b[1] - a[1] || a[0] - b[0]; }).slice(0, 15).map(function (x) { return x[0]; });
    }
    var peakH = 0; for (h = 0; h < 24; h++) if (model.time[h] > model.time[peakH]) peakH = h;
    var html = '<thead><tr><th>100m区間</th>' + hours.map(function (x) { return '<th' + (x === peakH ? ' class="peakcol"' : '') + '>' + x + '時台</th>'; }).join('') + '</tr></thead><tbody>';
    meshes.forEach(function (mi) {
      var z = C.zoneOfMesh(mi), sec = C.sectionName(C.sectionOfKm(mi / 10 + 0.05));
      html += '<tr' + (z && z.equalize ? ' class="inzone"' : '') + '><th>' + C.meshLabel(mi) + '<small>' + esc(sec) + (z ? '・' + esc(z.name) : '') + '</small></th>';
      hours.forEach(function (x) {
        var sc = C.score(model, mi, x, month);
        html += '<td style="background:' + rampColor(sc / 100) + ';color:' + rampText(sc / 100) + '" title="' + C.meshLabel(mi) + ' ' + x + '時台：' + sc + '">' + sc + '</td>';
      });
      html += '</tr>';
    });
    $('riskTable').innerHTML = html + '</tbody>';

    // 拠点カード
    var d = $('riskDate').value || todayStr();
    var dj = (+d.slice(0, 4)) + '年' + (+d.slice(5, 7)) + '月' + (+d.slice(8, 10)) + '日';
    $('zoneCards').innerHTML = C.ZONES.map(function (z) {
      var a = Math.round(z.from * 10), b = Math.round(z.to * 10), best = { s: -1, h: 0, m: a }, lo = 101, hi = -1, k, hh, sc;
      for (k = a; k < b; k++) for (hh = 0; hh < 24; hh++) { sc = C.score(model, k, hh, month); if (sc > best.s) best = { s: sc, h: hh, m: k }; }
      for (hh = 19; hh <= 22; hh++) { sc = C.score(model, best.m, hh, month); lo = Math.min(lo, sc); hi = Math.max(hi, sc); }
      var where = z.equalize ? '区間全体が同じ値' : '最大は ' + C.meshLabel(best.m);
      return '<div class="zc"><p class="zc-name">' + esc(z.name + '（' + z.freq + '）') + '</p><p class="zc-range">' + esc(z.range) + '</p>' +
        '<p class="zc-when">' + esc(dj) + '：' + best.h + '時台が最大。19〜22時台は ' + lo + '〜' + hi + '。' + esc(where) + '</p>' +
        '<p class="zc-score">' + best.s + '<small>最大スコア（0〜100）</small></p></div>';
    }).join('');
  }
  function renderWeights() {
    var p = model.params, D = C.DEFAULT_PARAMS;
    var peakH = 0, peakM = 0, i;
    for (i = 0; i < 24; i++) if (model.hourCnt[i] > model.hourCnt[peakH]) peakH = i;
    for (i = 0; i < 12; i++) if (model.monthCnt[i] > model.monthCnt[peakM]) peakM = i;
    var rows = [
      ['場所', 'wCollision', '衝突1件の重み', '100mごとに「件数×重み」を合計し、全線で最大の100mを1とする'],
      ['場所', 'wSighting', '鹿確認1件の重み', '同上'],
      ['場所', 'wPatrol', '巡回での検知1件の重み', '同上（巡回記録が入ってから効く）'],
      ['場所', 'smooth', '隣の100mを足す割合', '位置の記録のずれをならすため、両隣の合計にこの割合を掛けて足す'],
      ['時間帯', 'timeFloor', '時間帯の下限', '「その時台の件数 ÷ 最多の時台（' + peakH + '時台・' + model.hourCnt[peakH] + '件）」を、この下限〜1の範囲に置き換える'],
      ['月', 'monthFloor', '月の下限', '「その月の件数 ÷ 最多の月（' + (peakM + 1) + '月・' + model.monthCnt[peakM] + '件）」を、この下限〜1の範囲に置き換える']
    ];
    var changed = Object.keys(D).some(function (k) { return p[k] !== D[k]; });
    $('weightTable').innerHTML = '<thead><tr><th>要素</th><th>項目</th><th class="r">値</th><th>使い方</th></tr></thead><tbody>' + rows.map(function (r) {
      var val = EDIT ? '<input type="number" step="0.1" min="0" data-param="' + r[1] + '" value="' + p[r[1]] + '" aria-label="' + esc(r[2]) + '">' : String(p[r[1]]);
      return '<tr><td>' + r[0] + '</td><td>' + esc(r[2]) + '</td><td class="r">' + val + '</td><td>' + esc(r[3]) + '</td></tr>';
    }).join('') + '</tbody>' +
      '<tfoot><tr><td colspan="4">' + (changed ? '<b>重みを既定値から変えています（この端末のみ）。</b> ' : '重みは仮に置いた値です。') +
      (EDIT ? '<button type="button" id="resetParams">既定値に戻す</button>' : '') + '　計算式：' + esc(model.version) + '</td></tr></tfoot>';
    $('timedN').textContent = sum.timeKnown;
    $('tfVal').textContent = p.timeFloor;
    if (EDIT) {
      $('weightTable').querySelectorAll('input[data-param]').forEach(function (inp) {
        inp.addEventListener('change', function () {
          var v = parseFloat(inp.value); if (isNaN(v) || v < 0) return;
          var np = {}; Object.keys(D).forEach(function (k) { np[k] = model.params[k]; });
          var key = inp.getAttribute('data-param');
          np[key] = (key === 'timeFloor' || key === 'monthFloor') ? Math.min(1, v) : v;
          st.params = np; save(LS.params, np); refresh();
        });
      });
      var rb = $('resetParams'); if (rb) rb.addEventListener('click', function () { st.params = null; try { localStorage.removeItem(LS.params); } catch (e) { /* 何もしない */ } refresh(); });
    }
  }

  // ---------- 4. 集計 ----------
  function chartFont() { return getComputedStyle(document.body).fontFamily; }
  function stackedSets(arr) {
    var keys = ['collision', 'sighting'].concat(hasPatrolEvents() ? ['patrol'] : []);
    return keys.map(function (k) {
      return { label: TYPE_JA[k], data: arr.map(function (x) { return x[k]; }), backgroundColor: COLORS[k], borderColor: '#fff', borderWidth: 1, borderRadius: 3 };
    });
  }
  function mkChart(id, cfg) {
    if (!window.Chart) return;
    if (charts[id]) charts[id].destroy();
    charts[id] = new window.Chart($(id), cfg);
  }
  function baseOpts(extra) {
    var o = {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', align: 'start', labels: { boxWidth: 16, boxHeight: 16, font: { size: 15, weight: '900' } } },
        tooltip: { titleFont: { size: 15, weight: '900' }, bodyFont: { size: 15, weight: '700' }, footerFont: { size: 14 },
          callbacks: { footer: function (items) { return '合計 ' + items.reduce(function (a, it) { return a + (it.parsed[it.chart.options.indexAxis === 'y' ? 'x' : 'y'] || 0); }, 0) + '件'; } } }
      },
      scales: {
        x: { stacked: true, grid: { display: false }, ticks: { font: { size: 14, weight: '700' }, color: '#0b1712' } },
        y: { stacked: true, beginAtZero: true, grid: { color: '#dde7e2' }, ticks: { precision: 0, font: { size: 14, weight: '700' }, color: '#0b1712' }, title: { display: true, text: '件', font: { size: 14, weight: '900' } } }
      }
    };
    if (extra) extra(o);
    return o;
  }
  // キロ程グラフ：駅の位置と拠点の範囲を重ねる
  var kmOverlay = {
    id: 'kmOverlay',
    beforeDatasetsDraw: function (chart) {
      var x = chart.scales.x, area = chart.chartArea, ctx = chart.ctx;
      var step = x.getPixelForValue(1) - x.getPixelForValue(0), x0 = x.getPixelForValue(0) - step / 2;
      ctx.save();
      C.ZONES.forEach(function (z) {
        var a = x0 + z.from * 10 * step, b = x0 + z.to * 10 * step;
        ctx.fillStyle = 'rgba(2,250,138,0.28)'; ctx.fillRect(a, area.top, Math.max(b - a, 3), area.bottom - area.top);
        ctx.fillStyle = '#046c41'; ctx.font = '900 14px ' + chartFont(); ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        ctx.fillText(z.name, (a + b) / 2, area.top + 2);
      });
      ctx.restore();
    },
    afterDatasetsDraw: function (chart) {
      var x = chart.scales.x, area = chart.chartArea, ctx = chart.ctx;
      var step = x.getPixelForValue(1) - x.getPixelForValue(0), x0 = x.getPixelForValue(0) - step / 2;
      ctx.save();
      C.STATIONS.forEach(function (s) {
        var px = x0 + s.km * 10 * step;
        ctx.strokeStyle = '#2b3a33'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(px, area.top + 22); ctx.lineTo(px, area.bottom); ctx.stroke();
        ctx.setLineDash([]);
        ctx.translate(px, area.top + 26); ctx.rotate(Math.PI / 2);
        ctx.font = '900 13px ' + chartFont(); ctx.textAlign = 'left'; ctx.textBaseline = s.km > 18 ? 'top' : 'bottom';
        ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.strokeText(s.name, 0, s.km > 18 ? 3 : -3);
        ctx.fillStyle = '#0b1712'; ctx.fillText(s.name, 0, s.km > 18 ? 3 : -3);
        ctx.setTransform(chart.currentDevicePixelRatio, 0, 0, chart.currentDevicePixelRatio, 0, 0);
      });
      ctx.restore();
    }
  };
  function renderCharts() {
    if (window.Chart) {
      window.Chart.defaults.font.family = chartFont();
      window.Chart.defaults.color = '#0b1712';
    }
    var i, topMesh = 0, topCol = 0;
    sum.byMesh.forEach(function (m, idx) { if (m.total > sum.byMesh[topMesh].total) topMesh = idx; if (m.collision > sum.byMesh[topCol].collision) topCol = idx; });

    // キロ程別
    var kmLabels = []; for (i = 0; i < C.MESH_COUNT; i++) kmLabels.push((i / 10).toFixed(1));
    mkChart('chKm', { type: 'bar', data: { labels: kmLabels, datasets: stackedSets(sum.byMesh).map(function (d) { d.borderWidth = 0; d.borderRadius = 1; d.barPercentage = 1; d.categoryPercentage = 0.92; return d; }) },
      options: baseOpts(function (o) {
        o.scales.x.ticks.autoSkip = false; o.scales.x.ticks.maxRotation = 0;
        o.scales.y.suggestedMax = Math.ceil(sum.byMesh[topMesh].total * 1.18);
        o.scales.x.ticks.callback = function (v, idx) { var w = this.chart.width; var every = w < 520 ? 40 : w < 820 ? 20 : 10; return idx % every === 0 ? (idx / 10) + 'km' : null; };
        o.plugins.tooltip.callbacks.title = function (items) { return C.meshLabel(items[0].dataIndex) + '（' + C.sectionName(C.sectionOfKm(items[0].dataIndex / 10 + 0.05)) + '）'; };
      }), plugins: [kmOverlay] });
    $('capKm').textContent = '最多は' + C.meshLabel(topMesh) + 'の' + sum.byMesh[topMesh].total + '件。16km台に' + sum.km16 + '件（全体の' + pct(sum.km16, sum.total) + '%）。衝突が最も多い100mは' + C.meshLabel(topCol) + 'の' + sum.byMesh[topCol].collision + '件。緑の帯は巡回の拠点、点線は駅。';
    var kmRows = []; sum.byMesh.forEach(function (m, idx) { if (m.total) kmRows.push([C.meshLabel(idx), C.sectionName(C.sectionOfKm(idx / 10 + 0.05)), m.collision, m.sighting, m.total]); });
    $('tbKm').innerHTML = tableHtml(['100m区間', '駅間', '衝突', '鹿確認', '合計'], kmRows);

    // 駅間別
    var secs = sum.bySection.slice(), unk = { name: '位置未確定', collision: 0, sighting: 0, patrol: 0, total: 0 };
    events.forEach(function (e) { if (e.secIdx == null) { unk[e.type]++; unk.total++; } });
    if (unk.total) secs = secs.concat([unk]);
    mkChart('chSec', { type: 'bar', data: { labels: secs.map(function (s) { return s.name; }), datasets: stackedSets(secs) },
      options: baseOpts(function (o) {
        o.indexAxis = 'y';
        o.scales.x.grid = { color: '#dde7e2' }; o.scales.x.beginAtZero = true; o.scales.x.ticks.precision = 0; o.scales.x.title = { display: true, text: '件', font: { size: 14, weight: '900' } };
        o.scales.y.grid = { display: false }; delete o.scales.y.title; o.scales.y.ticks.font = { size: 14, weight: '900' };
      }) });
    var topSec = 0; sum.bySection.forEach(function (s, idx) { if (s.total > sum.bySection[topSec].total) topSec = idx; });
    $('capSec').textContent = '駅間はキロ程から自動で割り当てています。' + sum.bySection[topSec].name + 'が' + sum.bySection[topSec].total + '件。' + (unk.total ? '位置未確定は' + unk.total + '件。' : '');
    $('tbSec').innerHTML = tableHtml(['駅間', '衝突', '鹿確認', '合計'], secs.map(function (s) { return [s.name, s.collision, s.sighting, s.total]; }));

    // 時間帯別
    var hl = []; for (i = 0; i < 24; i++) hl.push(i + '時');
    mkChart('chHour', { type: 'bar', data: { labels: hl, datasets: stackedSets(sum.byHour) },
      options: baseOpts(function (o) { o.scales.x.ticks.maxRotation = 0; o.scales.x.ticks.callback = function (v, idx) { return (this.chart.width < 520 ? idx % 3 === 0 : idx % 2 === 1 || this.chart.width > 700) ? idx + '時' : null; };
        o.plugins.tooltip.callbacks.title = function (items) { return items[0].dataIndex + '時台'; }; }) });
    var eve = sum.byHour[19].total + sum.byHour[20].total + sum.byHour[21].total + sum.byHour[22].total;
    $('capHour').textContent = '時刻が分かる' + sum.timeKnown + '件のみ（' + sum.timeUnknown + '件は時刻の記録がなく除外）。' + sum.maxHour + '時台が' + sum.byHour[sum.maxHour].total + '件で最多、19〜22時台で' + eve + '件。列車が走る時間の記録である点に注意。';
    var hr = []; sum.byHour.forEach(function (h, idx) { if (h.total) hr.push([idx + '時台', h.collision, h.sighting, h.total]); });
    $('tbHour').innerHTML = tableHtml(['時間帯', '衝突', '鹿確認', '合計'], hr);

    // 年度別
    var fys = Object.keys(sum.byFY).map(Number).sort(function (a, b) { return a - b; });
    mkChart('chFy', { type: 'bar', data: { labels: fys.map(function (y) { return y + '年度'; }), datasets: stackedSets(fys.map(function (y) { return sum.byFY[y]; })) },
      options: baseOpts(function (o) { o.scales.x.ticks.maxRotation = 0; o.scales.x.ticks.callback = function (v, idx) { return this.chart.width < 520 ? String(fys[idx]).slice(2) + '年度' : fys[idx] + '年度'; }; }) });
    $('capFy').textContent = '年度は4月〜翌3月。2020年度は10月から、2026年度は6月までの記録。鹿確認の記録は2021年度から。';
    $('tbFy').innerHTML = tableHtml(['年度', '衝突', '鹿確認', '合計'], fys.map(function (y) { var f = sum.byFY[y]; return [y + '年度', f.collision, f.sighting, f.total]; }));

    // 月別
    var ml = []; for (i = 1; i <= 12; i++) ml.push(i + '月');
    mkChart('chMonth', { type: 'bar', data: { labels: ml, datasets: stackedSets(sum.byMonth) }, options: baseOpts(function (o) { o.scales.x.ticks.maxRotation = 0; }) });
    $('capMonth').textContent = '全期間を月ごとに合計。スコアの「月」の係数に使っています。';
    $('tbMonth').innerHTML = tableHtml(['月', '衝突', '鹿確認', '合計'], sum.byMonth.map(function (m, idx) { return [(idx + 1) + '月', m.collision, m.sighting, m.total]; }));

    // 蓄積
    var goal = CFG.TARGET_EVENTS || 300, now = sum.total;
    $('progNow').textContent = now; $('progGoal').textContent = goal;
    $('progFill').style.width = Math.min(100, now / goal * 100) + '%';
    $('progBar').setAttribute('aria-label', '目標' + goal + '件に対して' + now + '件');
    $('progNote').textContent = '目標の' + pct(now, goal) + '%。' + (now < goal ? 'あと' + (goal - now) + '件。' : '目標に届きました。') + '実証の巡回で検知した記録も、ここに加わります。';
  }

  // ---------- 5. 実証計画（データ由来の一文） ----------
  function renderPlan() {
    var A = C.ZONES[0], B = C.ZONES[1];
    var a1 = C.countInRange(events, A.from, A.to), a2 = C.countInRange(events, A.from, A.to, true);
    $('baseA').textContent = '記録が最も集まる区間。16.0km以上16.6km未満に' + a1 + '件（16.6kmちょうどの' + (a2 - a1) + '件を含めると' + a2 + '件）。区間全体を同じ重みで巡回します。';
    $('baseB').textContent = '5.0km以上9.0km未満に' + C.countInRange(events, B.from, B.to) + '件。隼〜安部と安部〜八東にまたがります。';
    var eve = sum.byHour[19].total + sum.byHour[20].total + sum.byHour[21].total + sum.byHour[22].total;
    $('baseT').textContent = '時刻が分かる' + sum.timeKnown + '件のうち、19〜22時台が' + eve + '件。1日1拠点で回ります。';
  }

  // ---------- 6. データ投入 ----------
  var pendingCsv = null;
  function describe(evs) {
    var s = C.summarize(evs), warn = evs.filter(function (e) { return e.warnings.length; });
    return evs.length + '件（衝突' + s.byType.collision + '・鹿確認' + s.byType.sighting + (s.byType.patrol ? '・巡回' + s.byType.patrol : '') + '）／キロ程あり' + s.kmKnown + '件・駅間名のみ' + s.sectionOnly + '件・位置未確定' + s.positionUnknown + '件／時刻不明' + s.timeUnknown + '件' +
      (warn.length ? '<br><span class="ng">注意のある行：' + warn.length + '件（' + esc(warn.slice(0, 3).map(function (e) { return (e.rawDate || '日付なし') + '→' + e.warnings.join('・'); }).join('、')) + (warn.length > 3 ? ' ほか' : '') + '）</span>' : '');
  }
  function initInput() {
    if (!EDIT) return;
    var sel = $('evSection');
    for (var i = 0; i < C.STATIONS.length - 1; i++) { var o = document.createElement('option'); o.value = C.sectionName(i); o.textContent = C.sectionName(i); sel.appendChild(o); }
    document.querySelectorAll('#input input[type=date]').forEach(function (d) { d.value = todayStr(); });

    $('csvFile').addEventListener('change', function () {
      var f = this.files[0]; if (!f) return;
      var rd = new FileReader(); rd.onload = function () { $('csvText').value = rd.result; previewCsv(); }; rd.readAsText(f);
    });
    function previewCsv() {
      var parsed = C.csvToObjects($('csvText').value);
      if (!parsed.headerFound) { pendingCsv = null; $('csvAdd').disabled = true; $('csvResult').innerHTML = '<span class="ng">列名の行が見つかりません。1行目に date_raw（日付）・section（区間）・kilo（キロ程）のいずれかが必要です。</span>'; return; }
      var objs = parsed.objects.filter(function (o) { return o.date_raw || o.section || o.kilo; });
      var evs = objs.map(function (o, idx) { return C.normalizeEvent(o, 'preview', idx + 1); });
      pendingCsv = objs; $('csvAdd').disabled = !objs.length;
      $('csvResult').innerHTML = '<span class="ok">読み取り：</span>' + describe(evs) + (parsed.unknownHeaders.length ? '<br>使わない列：' + esc(parsed.unknownHeaders.join('、')) : '');
    }
    $('csvPreview').addEventListener('click', previewCsv);
    $('csvAdd').addEventListener('click', function () {
      if (!pendingCsv || !pendingCsv.length) return;
      st.userRaw = st.userRaw.concat(pendingCsv); save(LS.events, st.userRaw);
      $('csvResult').innerHTML = '<span class="ok">' + pendingCsv.length + '件を追加しました。</span>';
      pendingCsv = null; $('csvAdd').disabled = true; $('csvText').value = ''; $('csvFile').value = ''; refresh();
    });

    $('evForm').addEventListener('submit', function (ev) {
      ev.preventDefault(); var f = new FormData(this);
      var type = f.get('type'), sp = f.get('species');
      st.userRaw.push({ sheet: type, date_raw: f.get('date'), time: f.get('time') || '', section: f.get('km') ? '' : (f.get('section') || ''), kilo: f.get('km') || '', cause: sp + (type === '衝突' ? 'と衝突' : '確認') });
      save(LS.events, st.userRaw); this.querySelector('[name=km]').value = ''; this.querySelector('[name=time]').value = ''; refresh();
    });
    $('patForm').addEventListener('submit', function (ev) {
      ev.preventDefault(); var f = new FormData(this);
      st.patrols.push({ date: f.get('date'), zone: f.get('zone'), start: f.get('start') || '', end: f.get('end') || '', count: +f.get('count') || 0, km: f.get('km') || '', time: f.get('time') || '', action: f.get('action'), result: f.get('result') || '' });
      save(LS.patrols, st.patrols); this.querySelector('[name=km]').value = ''; this.querySelector('[name=count]').value = '0'; refresh();
    });
    $('envForm').addEventListener('submit', function (ev) {
      ev.preventDefault(); var f = new FormData(this);
      st.env.push({ date: f.get('date'), time: f.get('time') || '', weather: f.get('weather'), temp: f.get('temp') || '', snow: f.get('snow') || '', wind: f.get('wind') || '' });
      save(LS.env, st.env); refresh();
    });

    $('dlRisk').addEventListener('click', function () { var d = $('riskDate').value || todayStr(); download('wakasa-risk-' + d + '.csv', C.riskCsv(model, d)); });
    $('dlEvents').addEventListener('click', function () {
      download('wakasa-events-' + todayStr() + '.csv', C.toCSV(['source', 'type', 'species', 'date', 'time', 'km', 'section', 'section_from', 'raw_date', 'raw_section'],
        events.map(function (e) { return [e.source, TYPE_JA[e.type], e.species, e.y != null && e.m != null ? e.y + '-' + pad2(e.m) + '-' + pad2(e.d) : '', e.hour != null ? pad2(e.hour) + ':' + pad2(e.minute) : '', e.km != null ? e.km.toFixed(3) : '', e.secIdx != null ? C.sectionName(e.secIdx) : '位置未確定', e.secIdx == null ? '' : e.secFromKm ? 'キロ程から' : '駅間名から', e.rawDate, e.rawSection]; })));
    });
    $('dlPatrols').addEventListener('click', function () {
      download('wakasa-patrols-' + todayStr() + '.csv', C.toCSV(['date', 'zone', 'start', 'end', 'count', 'km', 'time', 'action', 'result'], st.patrols.map(function (p) { return [p.date, p.zone, p.start, p.end, p.count, p.km, p.time, p.action, p.result]; })));
    });
    $('dlEnv').addEventListener('click', function () {
      download('wakasa-env-' + todayStr() + '.csv', C.toCSV(['date', 'time', 'weather', 'temp_c', 'snow_cm', 'wind_ms'], st.env.map(function (p) { return [p.date, p.time, p.weather, p.temp, p.snow, p.wind]; })));
    });
    $('dlBackup').addEventListener('click', function () {
      download('wakasa-local-' + todayStr() + '.json', JSON.stringify({ version: 1, saved: new Date().toISOString(), events: st.userRaw, patrols: st.patrols, env: st.env, params: st.params }, null, 1), 'application/json');
    });
    $('loadBackup').addEventListener('change', function () {
      var f = this.files[0], self = this; if (!f) return;
      var rd = new FileReader();
      rd.onload = function () {
        try {
          var j = JSON.parse(rd.result);
          if (!Array.isArray(j.events) || !Array.isArray(j.patrols) || !Array.isArray(j.env)) throw new Error('形式が違います');
          if (!confirm('この端末の追加データを、読み込んだ内容（イベント' + j.events.length + '件・巡回' + j.patrols.length + '件・環境' + j.env.length + '件）に置き換えます。')) return;
          st.userRaw = j.events; st.patrols = j.patrols; st.env = j.env; st.params = j.params || null;
          save(LS.events, st.userRaw); save(LS.patrols, st.patrols); save(LS.env, st.env); if (st.params) save(LS.params, st.params);
          refresh();
        } catch (e) { alert('読み込めませんでした：' + e.message); }
        self.value = '';
      };
      rd.readAsText(f);
    });
    $('clearLocal').addEventListener('click', function () {
      if (!confirm('この端末に追加したイベント・巡回記録・環境特徴量・重みの変更をすべて消します。元の記録（' + base.length + '件）は消えません。')) return;
      st.userRaw = []; st.patrols = []; st.env = []; st.params = null;
      try { Object.keys(LS).forEach(function (k) { localStorage.removeItem(LS[k]); }); } catch (e) { /* 何もしない */ }
      refresh();
    });
    $('localLists').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-del]'); if (!b) return;
      var kind = b.getAttribute('data-del'), idx = +b.getAttribute('data-idx');
      if (kind === 'ev') { st.userRaw.splice(idx, 1); save(LS.events, st.userRaw); }
      if (kind === 'pat') { st.patrols.splice(idx, 1); save(LS.patrols, st.patrols); }
      if (kind === 'env') { st.env.splice(idx, 1); save(LS.env, st.env); }
      refresh();
    });
  }
  function renderLocal() {
    if (!EDIT) return;
    var det = st.patrols.filter(function (p) { return +p.count > 0; }).length;
    $('localSummary').innerHTML = '追加イベント <b>' + st.userRaw.length + '</b>件／巡回記録 <b>' + st.patrols.length + '</b>件（うち検知あり' + det + '件）／環境特徴量 <b>' + st.env.length + '</b>件。元の記録は' + base.length + '件。';
    function del(kind, i) { return '<button type="button" data-del="' + kind + '" data-idx="' + i + '">消す</button>'; }
    var h = '';
    h += '<h4>追加イベント</h4>' + (st.userRaw.length ? '<div class="tablewrap"><table class="plain"><thead><tr><th>種別</th><th>日付</th><th>位置</th><th>原因</th><th></th></tr></thead><tbody>' + st.userRaw.map(function (o, i) {
      var e = C.normalizeEvent(o, 'local', i + 1);
      return '<tr><td>' + TYPE_JA[e.type] + '</td><td>' + esc(dateJa(e) + ' ' + (e.hour != null ? timeJa(e) : '')) + '</td><td>' + (e.km != null ? e.km.toFixed(3) + 'km' : e.secIdx != null ? esc(C.sectionName(e.secIdx)) + '（駅間のみ）' : '位置未確定') + '</td><td>' + esc(e.species) + '</td><td>' + del('ev', i) + '</td></tr>';
    }).join('') + '</tbody></table></div>' : '<p>なし</p>');
    h += '<h4>巡回記録</h4>' + (st.patrols.length ? '<div class="tablewrap"><table class="plain"><thead><tr><th>日付</th><th>拠点</th><th>時間</th><th>検知</th><th>追い払い</th><th></th></tr></thead><tbody>' + st.patrols.map(function (p, i) {
      return '<tr><td>' + esc(p.date) + '</td><td>' + esc(p.zone) + '拠点</td><td>' + esc((p.start || '') + '〜' + (p.end || '')) + '</td><td>' + esc(p.count) + '頭' + (p.km ? '（' + esc(p.km) + 'km）' : '') + '</td><td>' + esc(p.action) + (p.result ? '／' + esc(p.result) : '') + '</td><td>' + del('pat', i) + '</td></tr>';
    }).join('') + '</tbody></table></div>' : '<p>なし</p>');
    h += '<h4>環境特徴量</h4>' + (st.env.length ? '<div class="tablewrap"><table class="plain"><thead><tr><th>日付</th><th>時刻</th><th>天候</th><th>気温</th><th>積雪</th><th>風速</th><th></th></tr></thead><tbody>' + st.env.map(function (p, i) {
      return '<tr><td>' + esc(p.date) + '</td><td>' + esc(p.time) + '</td><td>' + esc(p.weather) + '</td><td>' + esc(p.temp) + '</td><td>' + esc(p.snow) + '</td><td>' + esc(p.wind) + '</td><td>' + del('env', i) + '</td></tr>';
    }).join('') + '</tbody></table></div>' : '<p>なし</p>');
    $('localLists').innerHTML = h;
  }

  // ---------- 全体 ----------
  function refresh() {
    events = allEvents();
    sum = C.summarize(events);
    model = C.buildModel(events, st.params);
    document.body.classList.toggle('has-patrol', hasPatrolEvents());
    renderKpis(); drawHeat(); drawEvents(); renderRisk(); renderWeights(); renderCharts(); renderPlan(); renderLocal();
  }
  function init() {
    $('riskDate').value = todayStr();
    ['riskDate', 'riskRange', 'riskAllHours'].forEach(function (id) { $(id).addEventListener('change', renderRisk); });
    $('buildInfo').textContent = '／データ更新日 ' + (window.WAKASA_EVENTS_BUILT || '') + '／計算式 ' + C.MODEL_VERSION;
    $('modeLabel').textContent = EDIT ? '社内モード（データ投入を表示中）' : '閲覧専用で表示中';
    if (EDIT) {
      var a = $('modeToggle'); a.textContent = '閲覧専用の表示に切り替える';
      a.href = location.pathname;
    } else $('modeToggle').remove();
    initMap(); initInput(); refresh();
    var rt; window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(function () { if (map) map.invalidateSize(); }, 200); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  // 動作確認用（コンソールから window.__wakasa で集計値を見られる）
  window.__wakasa = { get events() { return events; }, get summary() { return sum; }, get model() { return model; }, core: C };
})();
