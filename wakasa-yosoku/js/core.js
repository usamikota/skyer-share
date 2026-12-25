/*
 * 若桜鉄道 出没予測システム — 計算の中核（ブラウザと Node の両方で動く）
 *  - CSV の読み取りとイベントの正規化
 *  - 駅間の自動導出、100m メッシュ集計
 *  - リスクスコア v0（重みを開示した試算。学習済みAIではない）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WakasaCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 若桜線の駅と営業キロ（公表値）。9駅・8駅間。
  var STATIONS = [
    { name: '郡家', km: 0.0 }, { name: '八頭高校前', km: 0.9 }, { name: '因幡船岡', km: 2.4 },
    { name: '隼', km: 4.4 }, { name: '安部', km: 7.1 }, { name: '八東', km: 9.8 },
    { name: '徳丸', km: 11.6 }, { name: '丹比', km: 13.5 }, { name: '若桜', km: 19.2 }
  ];
  var LINE_KM = 19.2;
  var MESH_COUNT = 192; // 100m × 192 = 19.2km

  // 実証の拠点。A拠点は区間全体を同じ重みで扱う（事業者決定）。
  var ZONES = [
    { id: 'A', name: 'A拠点', range: '丹比〜若桜 16.0〜16.6km', from: 16.0, to: 16.6, freq: '週2回', equalize: true },
    { id: 'B', name: 'B拠点', range: '隼〜安部〜八東 5〜8km台', from: 5.0, to: 9.0, freq: '週1回', equalize: false }
  ];

  // v0 の重み（仮置き。データから学習した値ではない）
  var DEFAULT_PARAMS = {
    wCollision: 3,   // 衝突1件の重み
    wSighting: 1,    // 鹿確認1件の重み
    wPatrol: 1,      // 巡回での検知1件の重み
    smooth: 0.5,     // 隣の100mメッシュの件数を足す割合
    timeFloor: 0.3,  // 時間帯係数の下限（記録のない時間帯を0にしない）
    monthFloor: 0.7  // 月係数の下限
  };
  var MODEL_VERSION = 'v0-rule-20261214';

  function nfkc(s) { return (s == null ? '' : String(s)).normalize('NFKC'); }
  function sectionName(i) { return STATIONS[i].name + '〜' + STATIONS[i + 1].name; }

  // ---------- CSV ----------
  function parseCSV(text) {
    text = String(text || '').replace(/^﻿/, '');
    var rows = [], row = [], cur = '', q = false, i, c;
    for (i = 0; i < text.length; i++) {
      c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',' || c === '\t') { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cur); cur = '';
        if (row.some(function (v) { return v.trim() !== ''; })) rows.push(row);
        row = [];
      } else cur += c;
    }
    row.push(cur);
    if (row.some(function (v) { return v.trim() !== ''; })) rows.push(row);
    return rows;
  }

  var HEADER_ALIASES = {
    sheet: ['sheet', 'type', '種別', '区分', 'シート'],
    no: ['no', 'no.', '番号'],
    date_raw: ['date_raw', 'date', '日付', '発生日', '発生日時', '日時', '年月日'],
    time: ['time', '時刻', '時間', '発生時刻'],
    section: ['section', '区間', '駅間'],
    kilo: ['kilo', 'km', 'キロ程', 'キロ'],
    cause: ['cause', '原因', '獣種', 'species'],
    year_hint: ['year_hint', 'year', '年']
  };

  function csvToObjects(text) {
    var rows = parseCSV(text);
    if (!rows.length) return { objects: [], unknownHeaders: [], headerFound: false };
    var head = rows[0].map(function (h) { return nfkc(h).trim().toLowerCase(); });
    var map = {}, unknown = [];
    head.forEach(function (h, idx) {
      var hit = null;
      Object.keys(HEADER_ALIASES).forEach(function (k) {
        if (HEADER_ALIASES[k].indexOf(h) >= 0) hit = k;
      });
      if (hit && map[hit] === undefined) map[hit] = idx; else if (h) unknown.push(rows[0][idx]);
    });
    var headerFound = map.date_raw !== undefined || map.section !== undefined || map.kilo !== undefined;
    if (!headerFound) return { objects: [], unknownHeaders: unknown, headerFound: false };
    var objects = rows.slice(1).map(function (r) {
      var o = {};
      Object.keys(map).forEach(function (k) { o[k] = (r[map[k]] || '').trim(); });
      return o;
    });
    return { objects: objects, unknownHeaders: unknown, headerFound: true };
  }

  // ---------- 位置 ----------
  function sectionOfKm(km) {
    if (km == null || isNaN(km) || km < 0 || km > LINE_KM) return null;
    for (var i = 0; i < STATIONS.length - 1; i++) {
      if (km >= STATIONS[i].km && km < STATIONS[i + 1].km) return i;
    }
    return STATIONS.length - 2; // 19.2km ちょうど
  }

  // 「丹比～若桜」「若桜〜丹比」などの駅間名だけから駅間を決める。決められなければ null。
  function sectionFromName(text) {
    var t = nfkc(text).replace(/船岡/g, function (m, off, s) { return s.slice(Math.max(0, off - 2), off) === '因幡' ? m : '因幡船岡'; });
    var found = [];
    STATIONS.forEach(function (s, idx) { if (t.indexOf(s.name) >= 0 && found.indexOf(idx) < 0) found.push(idx); });
    // 「八東」は「八頭高校前」と別字。「高校前」だけの表記にも対応
    if (/高校前/.test(t) && found.indexOf(1) < 0) found.push(1);
    found.sort(function (a, b) { return a - b; });
    if (found.length === 2 && found[1] - found[0] === 1) return found[0];
    return null;
  }

  function meshOfKm(km) {
    if (km == null || isNaN(km) || km < 0 || km > LINE_KM) return null;
    return Math.min(MESH_COUNT - 1, Math.floor(km * 10 + 1e-6));
  }
  function meshLabel(i) { return (i / 10).toFixed(1) + '〜' + ((i + 1) / 10).toFixed(1) + 'km'; }
  function zoneOfMesh(i) {
    for (var z = 0; z < ZONES.length; z++) {
      if (i >= Math.round(ZONES[z].from * 10) && i < Math.round(ZONES[z].to * 10)) return ZONES[z];
    }
    return null;
  }

  // ---------- イベントの正規化 ----------
  function normalizeEvent(o, source, seq) {
    var dateText = nfkc(o.date_raw), sec = nfkc(o.section), cause = nfkc(o.cause), sheet = nfkc(o.sheet);
    var warnings = [];

    // 日付
    var y = null, m = null, d = null;
    var md = dateText.match(/(?:(20\d\d)\s*[\/年\-.]\s*)?(\d{1,2})\s*[\/月\-.]\s*(\d{1,2})/);
    if (md) {
      m = +md[2]; d = +md[3];
      if (md[1]) y = +md[1];
    }
    if (y == null && o.year_hint && /^20\d\d$/.test(nfkc(o.year_hint).trim())) y = +nfkc(o.year_hint).trim();
    if (m != null && (m < 1 || m > 12 || d < 1 || d > 31)) { m = null; d = null; }
    if (m == null) warnings.push('日付を読めない');
    else if (y == null) warnings.push('年が不明');

    // 時刻（時刻欄 → 日付欄 → 区間欄 の順に探す）
    var hour = null, minute = null;
    var timeText = nfkc(o.time) + ' ' + dateText + ' ' + sec;
    var tm = timeText.match(/(\d{1,2})\s*時\s*時?\s*(\d{1,2})\s*分/) || timeText.match(/(\d{1,2}):(\d{2})/);
    if (tm && +tm[1] <= 23 && +tm[2] <= 59) { hour = +tm[1]; minute = +tm[2]; }

    // キロ程（キロ程欄 → 区間欄の「(16k500m)」表記）
    var km = null;
    var kraw = nfkc(o.kilo).trim();
    if (kraw !== '' && !isNaN(parseFloat(kraw))) km = parseFloat(kraw);
    else {
      var km1 = sec.match(/(\d{1,2})\s*k\s*(\d{1,3})\s*m/i);
      var km2 = sec.match(/(\d{1,2}(?:\.\d+)?)\s*km/i);
      if (km1) km = +km1[1] + (+km1[2]) / 1000;
      else if (km2) km = parseFloat(km2[1]);
    }
    if (km != null && (km < 0 || km > LINE_KM)) { warnings.push('キロ程が範囲外(' + km + ')'); km = null; }

    // 種別
    var type;
    if (/確認|目撃|sighting/i.test(sheet)) type = 'sighting';
    else if (/巡回|patrol/i.test(sheet)) type = 'patrol';
    else if (/衝突|衝撃|接触|collision/i.test(sheet)) type = 'collision';
    else if (/と衝突|と衝撃|と接触|^衝突$|^接触$/.test(cause)) type = 'collision';
    else type = 'sighting';

    // 獣種
    var species = /猪|イノシシ/.test(cause) ? '猪' : /小動物/.test(cause) ? '小動物' : /鹿|シカ/.test(cause) ? '鹿' : '不明';

    // 駅間：キロ程があればキロ程から自動導出。なければ駅間名から。
    var secIdx = km != null ? sectionOfKm(km) : sectionFromName(sec);

    return {
      id: source + '-' + seq,
      source: source,           // base / import / form / patrol
      type: type, species: species,
      y: y, m: m, d: d, hour: hour, minute: minute,
      km: km, mesh: meshOfKm(km),
      secIdx: secIdx, secFromKm: km != null,
      rawDate: (o.date_raw || ''), rawSection: (o.section || ''), rawCause: (o.cause || ''),
      no: o.no || '', sheet: o.sheet || '',
      warnings: warnings
    };
  }

  function eventsFromCsv(text, source) {
    var parsed = csvToObjects(text);
    var events = parsed.objects
      .filter(function (o) { return (o.date_raw || o.section || o.kilo); })
      .map(function (o, i) { return normalizeEvent(o, source || 'import', i + 1); });
    return { events: events, headerFound: parsed.headerFound, unknownHeaders: parsed.unknownHeaders };
  }

  function fiscalYear(e) { return (e.y == null || e.m == null) ? null : (e.m <= 3 ? e.y - 1 : e.y); }

  // ---------- 集計 ----------
  function summarize(events) {
    var s = {
      total: events.length,
      byType: { collision: 0, sighting: 0, patrol: 0 },
      bySpecies: {},
      timeKnown: 0, timeUnknown: 0,
      kmKnown: 0, kmUnknown: 0, sectionOnly: 0, positionUnknown: 0,
      bySection: [], byHour: [], byMesh: [], byMonth: [], byFY: {},
      km16: 0, maxHour: null
    };
    var i;
    for (i = 0; i < STATIONS.length - 1; i++) s.bySection.push({ name: sectionName(i), collision: 0, sighting: 0, patrol: 0, total: 0 });
    for (i = 0; i < 24; i++) s.byHour.push({ collision: 0, sighting: 0, patrol: 0, total: 0 });
    for (i = 0; i < MESH_COUNT; i++) s.byMesh.push({ collision: 0, sighting: 0, patrol: 0, total: 0 });
    for (i = 0; i < 12; i++) s.byMonth.push({ collision: 0, sighting: 0, patrol: 0, total: 0 });
    events.forEach(function (e) {
      s.byType[e.type]++;
      s.bySpecies[e.species] = (s.bySpecies[e.species] || 0) + 1;
      if (e.hour != null) { s.timeKnown++; s.byHour[e.hour][e.type]++; s.byHour[e.hour].total++; } else s.timeUnknown++;
      if (e.km != null) {
        s.kmKnown++;
        s.byMesh[e.mesh][e.type]++; s.byMesh[e.mesh].total++;
        if (e.km >= 16 && e.km < 17) s.km16++;
      } else {
        s.kmUnknown++;
        if (e.secIdx != null) s.sectionOnly++; else s.positionUnknown++;
      }
      if (e.secIdx != null) { s.bySection[e.secIdx][e.type]++; s.bySection[e.secIdx].total++; }
      if (e.m != null) { s.byMonth[e.m - 1][e.type]++; s.byMonth[e.m - 1].total++; }
      var fy = fiscalYear(e);
      if (fy != null) {
        if (!s.byFY[fy]) s.byFY[fy] = { collision: 0, sighting: 0, patrol: 0, total: 0 };
        s.byFY[fy][e.type]++; s.byFY[fy].total++;
      }
    });
    var best = -1;
    s.byHour.forEach(function (h, idx) { if (h.total > best) { best = h.total; s.maxHour = idx; } });
    return s;
  }

  function countInRange(events, fromKm, toKm, inclusiveEnd) {
    return events.filter(function (e) {
      if (e.km == null) return false;
      return e.km >= fromKm - 1e-9 && (inclusiveEnd ? e.km <= toKm + 1e-9 : e.km < toKm - 1e-9);
    }).length;
  }

  // ---------- リスクスコア v0 ----------
  // score(メッシュ, 時, 月) = 100 × 場所 × (tf + (1-tf)×時間帯) × (mf + (1-mf)×月)
  //   場所   = メッシュの重み付き件数（隣接メッシュを smooth 倍で加算）÷ 全線の最大値
  //   時間帯 = その時台の件数（時刻が分かる記録のみ）÷ 最大の時台の件数
  //   月     = その月の件数 ÷ 最大の月の件数
  function buildModel(events, params) {
    var p = {}; Object.keys(DEFAULT_PARAMS).forEach(function (k) { p[k] = (params && params[k] != null) ? +params[k] : DEFAULT_PARAMS[k]; });
    var w = { collision: p.wCollision, sighting: p.wSighting, patrol: p.wPatrol };
    var raw = [], i;
    for (i = 0; i < MESH_COUNT; i++) raw.push(0);
    var hourCnt = [], monthCnt = [];
    for (i = 0; i < 24; i++) hourCnt.push(0);
    for (i = 0; i < 12; i++) monthCnt.push(0);
    events.forEach(function (e) {
      if (e.mesh != null) raw[e.mesh] += w[e.type];
      if (e.hour != null) hourCnt[e.hour]++;
      if (e.m != null) monthCnt[e.m - 1]++;
    });
    var sm = raw.map(function (v, idx) {
      return v + p.smooth * ((raw[idx - 1] || 0) + (raw[idx + 1] || 0));
    });
    var maxS = Math.max.apply(null, sm) || 1;
    var maxH = Math.max.apply(null, hourCnt) || 1;
    var maxM = Math.max.apply(null, monthCnt) || 1;
    var model = {
      version: MODEL_VERSION, params: p,
      rawWeight: raw,
      place: sm.map(function (v) { return v / maxS; }),
      time: hourCnt.map(function (v) { return v / maxH; }),
      month: monthCnt.map(function (v) { return v / maxM; }),
      hourCnt: hourCnt, monthCnt: monthCnt
    };
    // 拠点（equalize=true）は区間内の最大値でそろえる
    model.placePatrol = model.place.slice();
    ZONES.forEach(function (z) {
      if (!z.equalize) return;
      var a = Math.round(z.from * 10), b = Math.round(z.to * 10), mx = 0, k;
      for (k = a; k < b; k++) mx = Math.max(mx, model.place[k]);
      for (k = a; k < b; k++) model.placePatrol[k] = mx;
    });
    return model;
  }
  function factor(model, hour, month) {
    var p = model.params;
    return (p.timeFloor + (1 - p.timeFloor) * model.time[hour]) * (p.monthFloor + (1 - p.monthFloor) * model.month[month - 1]);
  }
  // 巡回用スコア（拠点内は同じ値）
  function score(model, mesh, hour, month) { return Math.round(100 * model.placePatrol[mesh] * factor(model, hour, month)); }
  // 100m 単位の素点（拠点内もそろえない）
  function scoreMesh(model, mesh, hour, month) { return Math.round(100 * model.place[mesh] * factor(model, hour, month)); }

  function csvEscape(v) { v = v == null ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function toCSV(header, rows) {
    return '﻿' + [header].concat(rows).map(function (r) { return r.map(csvEscape).join(','); }).join('\r\n') + '\r\n';
  }
  function riskCsv(model, dateStr) {
    var month = +dateStr.slice(5, 7);
    var rows = [], i, h, z, sec;
    for (i = 0; i < MESH_COUNT; i++) {
      if (model.place[i] <= 0) continue;
      z = zoneOfMesh(i); sec = sectionOfKm(i / 10 + 0.05);
      for (h = 0; h < 24; h++) {
        rows.push([dateStr, (i / 10).toFixed(1), ((i + 1) / 10).toFixed(1), sectionName(sec), z ? z.id : '', h,
          score(model, i, h, month), scoreMesh(model, i, h, month), model.version]);
      }
    }
    return toCSV(['date', 'km_from', 'km_to', 'section', 'zone', 'hour', 'score_patrol', 'score_mesh_raw', 'model'], rows);
  }

  return {
    STATIONS: STATIONS, LINE_KM: LINE_KM, MESH_COUNT: MESH_COUNT, ZONES: ZONES,
    DEFAULT_PARAMS: DEFAULT_PARAMS, MODEL_VERSION: MODEL_VERSION,
    nfkc: nfkc, parseCSV: parseCSV, csvToObjects: csvToObjects, eventsFromCsv: eventsFromCsv, normalizeEvent: normalizeEvent,
    sectionName: sectionName, sectionOfKm: sectionOfKm, sectionFromName: sectionFromName,
    meshOfKm: meshOfKm, meshLabel: meshLabel, zoneOfMesh: zoneOfMesh, fiscalYear: fiscalYear,
    summarize: summarize, countInRange: countInRange,
    buildModel: buildModel, score: score, scoreMesh: scoreMesh, riskCsv: riskCsv, toCSV: toCSV
  };
});
