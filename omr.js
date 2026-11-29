/* 검사지 표시 인식 엔진 (CDI · SAIC · TAIC)
 * 기기 안에서만 동작하는 순수 계산 코드입니다. 네트워크·AI를 쓰지 않습니다.
 * 입력: 회색조 이미지(Uint8Array, 가로 w, 세로 h)
 * 흐름: 이진화 → 긴 가로·세로 선 추적(휘어짐·기울기 허용) → 표 찾기 → 양식 판별 → 칸별 잉크 양 → 표시 판정
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OMR = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var WORK_W = 1400; // 분석용 가로 픽셀

  // ------------------------------------------------------------------ 양식 정의
  // cols: 표 안쪽 세로선 위치(표 왼쪽 끝 0 ~ 오른쪽 끝 1 비율)
  // opt: 보기별 [표시 칸 열, 보기 영역 시작 열, 보기 영역 끝 열] (열 번호는 0부터)
  var TEMPLATES = {
    SAIC: { test: 'SAIC', label: 'SAIC', cols: null, nCols: 8, nBody: 20, header: true, headerSep: true, first: 1,
      opt: [[2, 2, 3], [4, 4, 5], [6, 6, 7]] },
    TAIC: { test: 'TAIC', label: 'TAIC', cols: null, nCols: 5, nBody: 20, header: true, first: 1,
      opt: [[2, 2, 2], [3, 3, 3], [4, 4, 4]] },
    CDI1: { test: 'CDI', label: 'CDI 1~13번', cols: null, nCols: 7, nBody: 13, header: true, headerSep: true, first: 1,
      opt: [[1, 1, 2], [3, 3, 4], [5, 5, 6]] },
    CDI2: { test: 'CDI', label: 'CDI 14~27번', cols: null, nCols: 7, nBody: 14, header: false, first: 14,
      opt: [[1, 1, 2], [3, 3, 4], [5, 5, 6]] }
  };

  // ------------------------------------------------------------------ 기본 연산
  function toGray(rgba, w, h) {
    var g = new Uint8Array(w * h);
    for (var i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
    return g;
  }

  function rotateGray(g, w, h, rot) {
    rot = ((rot % 360) + 360) % 360;
    if (!rot) return { g: g, w: w, h: h };
    var o, x, y;
    if (rot === 180) {
      o = new Uint8Array(w * h);
      for (var i = 0, n = w * h; i < n; i++) o[n - 1 - i] = g[i];
      return { g: o, w: w, h: h };
    }
    o = new Uint8Array(w * h);
    if (rot === 90) { // 시계 방향
      for (y = 0; y < h; y++) for (x = 0; x < w; x++) o[x * h + (h - 1 - y)] = g[y * w + x];
    } else { // 270
      for (y = 0; y < h; y++) for (x = 0; x < w; x++) o[(w - 1 - x) * h + y] = g[y * w + x];
    }
    return { g: o, w: h, h: w };
  }

  // 지역 평균보다 충분히 어두운 픽셀 = 1
  function binarize(g, w, h, win, C, maxAbs) {
    var iw = w + 1, integ = new Uint32Array(iw * (h + 1)), x, y;
    for (y = 0; y < h; y++) {
      var rs = 0, ro = (y + 1) * iw, po = y * iw, go = y * w;
      for (x = 0; x < w; x++) { rs += g[go + x]; integ[ro + x + 1] = integ[po + x + 1] + rs; }
    }
    var r = win >> 1, out = new Uint8Array(w * h);
    for (y = 0; y < h; y++) {
      var y0 = y - r < 0 ? 0 : y - r, y1 = y + r + 1 > h ? h : y + r + 1, a = y1 * iw, b = y0 * iw, oo = y * w;
      for (x = 0; x < w; x++) {
        var x0 = x - r < 0 ? 0 : x - r, x1 = x + r + 1 > w ? w : x + r + 1;
        var s = integ[a + x1] - integ[b + x1] - integ[a + x0] + integ[b + x0];
        var mean = s / ((y1 - y0) * (x1 - x0)), v = g[oo + x];
        out[oo + x] = (v < mean - C && v < maxAbs) ? 1 : 0;
      }
    }
    return out;
  }

  // 가로로 길게 이어진 어두운 픽셀(작은 틈 허용)만 남긴 마스크
  function hRuns(bin, w, h, minLen, gap) {
    var m = new Uint8Array(w * h);
    for (var y = 0; y < h; y++) {
      var o = y * w, x = 0;
      while (x < w) {
        if (!bin[o + x]) { x++; continue; }
        var s = x, e = x, gg = 0, xx = x + 1;
        while (xx < w) {
          if (bin[o + xx]) { e = xx; gg = 0; } else if (++gg > gap) break;
          xx++;
        }
        if (e - s + 1 >= minLen) for (var k = s; k <= e; k++) m[o + k] = 1;
        x = e + 1;
      }
    }
    return m;
  }

  function transpose(a, w, h) {
    var t = new Uint8Array(w * h);
    for (var y = 0; y < h; y++) { var o = y * w; for (var x = 0; x < w; x++) t[x * h + y] = a[o + x]; }
    return t;
  }

  // 최소제곱 다항식(1·2차) — x를 [-1,1]로 정규화해 수치 안정
  function fitPoly(pts, deg) {
    var n = pts.length, i, xmin = Infinity, xmax = -Infinity;
    for (i = 0; i < n; i++) { if (pts[i][0] < xmin) xmin = pts[i][0]; if (pts[i][0] > xmax) xmax = pts[i][0]; }
    var c = (xmin + xmax) / 2, s = (xmax - xmin) / 2 || 1;
    if (n < 3 || xmax - xmin < 60) deg = Math.min(deg, 1);
    if (n < 2) deg = 0;
    var m = deg + 1, A = [], B = [], r, k;
    for (r = 0; r < m; r++) { A.push(new Float64Array(m)); B.push(0); }
    for (i = 0; i < n; i++) {
      var u = (pts[i][0] - c) / s, p = [1, u, u * u];
      for (r = 0; r < m; r++) { B[r] += p[r] * pts[i][1]; for (k = 0; k < m; k++) A[r][k] += p[r] * p[k]; }
    }
    // 가우스 소거
    for (r = 0; r < m; r++) {
      var piv = r;
      for (k = r + 1; k < m; k++) if (Math.abs(A[k][r]) > Math.abs(A[piv][r])) piv = k;
      var tA = A[r]; A[r] = A[piv]; A[piv] = tA; var tB = B[r]; B[r] = B[piv]; B[piv] = tB;
      if (Math.abs(A[r][r]) < 1e-12) { A[r][r] = 1e-12; }
      for (k = r + 1; k < m; k++) {
        var f = A[k][r] / A[r][r];
        for (var q = r; q < m; q++) A[k][q] -= f * A[r][q];
        B[k] -= f * B[r];
      }
    }
    var coef = new Array(m);
    for (r = m - 1; r >= 0; r--) {
      var sum = B[r];
      for (k = r + 1; k < m; k++) sum -= A[r][k] * coef[k];
      coef[r] = sum / A[r][r];
    }
    while (coef.length < 3) coef.push(0);
    var res = 0;
    for (i = 0; i < n; i++) {
      var uu = (pts[i][0] - c) / s, d = coef[0] + coef[1] * uu + coef[2] * uu * uu - pts[i][1];
      res += d * d;
    }
    return { c: c, s: s, a: coef, rms: Math.sqrt(res / Math.max(1, n)) };
  }
  function evalPoly(f, x) { var u = (x - f.c) / f.s; return f.a[0] + f.a[1] * u + f.a[2] * u * u; }
  function slopePoly(f, x) { var u = (x - f.c) / f.s; return (f.a[1] + 2 * f.a[2] * u) / f.s; }

  // ------------------------------------------------------------------ 선 추적
  // mask(가로 W, 세로 H)에서 가로 방향 선을 띠(strip)별 봉우리 → 연결 → 곡선 맞춤으로 찾는다.
  function trackLines(mask, W, H, S) {
    var nS = Math.floor(W / S), prof = new Float32Array(H), peaksBy = [], k, y, x;
    var thr = 0.55 * S;
    for (k = 0; k < nS; k++) {
      var x0 = k * S, x1 = x0 + S;
      for (y = 0; y < H; y++) { var c = 0, o = y * W; for (x = x0; x < x1; x++) c += mask[o + x]; prof[y] = c; }
      var pk = [];
      for (y = 2; y < H - 2; y++) {
        var v = prof[y - 2] + prof[y - 1] + prof[y] + prof[y + 1] + prof[y + 2];
        if (v < thr || prof[y] === 0) continue;
        var v1 = prof[y - 3 < 0 ? 0 : y - 3] + prof[y - 2] + prof[y - 1] + prof[y] + prof[y + 1];
        var v2 = prof[y - 1] + prof[y] + prof[y + 1] + prof[y + 2] + prof[y + 3 >= H ? H - 1 : y + 3];
        if (v < v1 || v < v2) continue;
        // 무게중심
        var sw = 0, sy = 0;
        for (var d = -3; d <= 3; d++) { var yy = y + d; if (yy < 0 || yy >= H) continue; sw += prof[yy]; sy += prof[yy] * yy; }
        var cy = sy / sw;
        if (pk.length && cy - pk[pk.length - 1].y < 4) { if (v > pk[pk.length - 1].v) pk[pk.length - 1] = { y: cy, v: v }; continue; }
        pk.push({ y: cy, v: v });
      }
      peaksBy.push(pk);
    }
    // 연결
    var tracks = [], active = [];
    for (k = 0; k < nS; k++) {
      var xc = k * S + S / 2, pk2 = peaksBy[k], cand = [], i, j;
      active = active.filter(function (t) { return k - t.lastK <= 7; });
      for (i = 0; i < active.length; i++) {
        var t = active[i], gapK = k - t.lastK, pred = t.lastY + t.slope * (xc - t.lastX), tol = 3 + 1.2 * (gapK - 1);
        for (j = 0; j < pk2.length; j++) {
          var dd = Math.abs(pk2[j].y - pred);
          if (dd <= tol) cand.push([dd, i, j]);
        }
      }
      cand.sort(function (a, b) { return a[0] - b[0]; });
      var usedT = {}, usedP = {};
      for (i = 0; i < cand.length; i++) {
        var ti = cand[i][1], pj = cand[i][2];
        if (usedT[ti] || usedP[pj]) continue;
        usedT[ti] = usedP[pj] = 1;
        var tr = active[ti], ny = pk2[pj].y, sl = (ny - tr.lastY) / (xc - tr.lastX);
        tr.slope = tr.pts.length > 1 ? 0.5 * tr.slope + 0.5 * sl : sl;
        tr.pts.push([xc, ny]); tr.lastK = k; tr.lastX = xc; tr.lastY = ny;
      }
      for (j = 0; j < pk2.length; j++) {
        if (usedP[j]) continue;
        var nt = { pts: [[xc, pk2[j].y]], lastK: k, lastX: xc, lastY: pk2[j].y, slope: 0 };
        tracks.push(nt); active.push(nt);
      }
    }
    var out = [];
    tracks.forEach(function (t) {
      if (t.pts.length < 4) return;
      var f = fitPoly(t.pts, 2);
      out.push({ f: f, x0: t.pts[0][0] - S / 2, x1: t.pts[t.pts.length - 1][0] + S / 2, n: t.pts.length, pts: t.pts });
    });
    // 끊긴 같은 선 잇기
    out.sort(function (a, b) { return a.x0 - b.x0; });
    var merged = true;
    while (merged) {
      merged = false;
      for (var a = 0; a < out.length && !merged; a++) {
        for (var b = 0; b < out.length && !merged; b++) {
          if (a === b) continue;
          var A = out[a], B = out[b];
          if (B.x0 < A.x1 - S || B.x0 - A.x1 > W * 0.35) continue;
          var ya = evalPoly(A.f, B.pts[0][0]), yb = evalPoly(B.f, A.pts[A.pts.length - 1][0]);
          if (Math.abs(ya - B.pts[0][1]) < 4 && Math.abs(yb - A.pts[A.pts.length - 1][1]) < 4) {
            var pts = A.pts.concat(B.pts).sort(function (p, q) { return p[0] - q[0]; });
            var nf = fitPoly(pts, 2);
            if (nf.rms > 2.5) continue;
            out[a] = { f: nf, x0: Math.min(A.x0, B.x0), x1: Math.max(A.x1, B.x1), n: pts.length, pts: pts };
            out.splice(b, 1); merged = true;
          }
        }
      }
    }
    out.forEach(function (t) {
      t.len = t.x1 - t.x0; t.mid = evalPoly(t.f, (t.x0 + t.x1) / 2);
      t.cov = lineCov(mask, W, H, t.f, Math.max(0, Math.round(t.x0)), Math.min(W - 1, Math.round(t.x1)));
    });
    return out;
  }

  // 맞춘 곡선을 따라 실제 선 픽셀이 이어진 비율(글자 줄에서 생긴 가짜 선은 낮게 나옴)
  function lineCov(mask, W, H, f, x0, x1) {
    var hit = 0, tot = 0;
    for (var x = x0; x <= x1; x++) {
      var yc = Math.round(evalPoly(f, x)), ok = 0;
      for (var d = -2; d <= 2 && !ok; d++) { var y = yc + d; if (y >= 0 && y < H && mask[y * W + x]) ok = 1; }
      hit += ok; tot++;
    }
    return tot ? hit / tot : 0;
  }

  // ------------------------------------------------------------------ 전처리 + 선 찾기
  function prepare(g, w, h) {
    var bin = binarize(g, w, h, 31, 18, 215);
    var hm = hRuns(bin, w, h, 24, 2);
    var bt = transpose(bin, w, h);          // 세로 방향을 가로로 바꿔 같은 코드 사용
    var vmT = hRuns(bt, h, w, 22, 2);
    var S = Math.max(16, Math.round(w / 44));
    var hl = trackLines(hm, w, h, S).filter(function (t) { return t.cov >= 0.7; });
    var vlT = trackLines(vmT, h, w, S);
    // 세로선: 좌표 바꿔 x = f(y). 글자 획이 줄마다 같은 자리에 반복돼 생긴 가짜 선은 끊김이 많아 걸러짐
    var vl = vlT.filter(function (t) { return t.cov >= 0.6 && t.n * S / t.len >= 0.7; })
      .map(function (t) { return { f: t.f, y0: t.x0, y1: t.x1, len: t.len, mid: t.mid, n: t.n, pts: t.pts, cov: t.cov }; });
    return { bin: bin, hm: hm, vmT: vmT, hl: hl, vl: vl, w: w, h: h, S: S };
  }

  // 가로 곡선 T(y=f(x))와 세로 곡선 V(x=f(y))의 교점
  function cross(T, V) {
    var x = evalPoly(V.f, evalPoly(T.f, V.xm != null ? V.xm : 0)), y;
    for (var i = 0; i < 4; i++) { y = evalPoly(T.f, x); x = evalPoly(V.f, y); }
    return { x: x, y: evalPoly(T.f, x) };
  }

  // 띠(위 T, 아래 B) 안에서 세로 곡선 V를 따라 실제 세로선 픽셀이 얼마나 이어지는지(0~1)
  function coverage(P, T, B, V) {
    var xm = evalPoly(V.f, (evalPoly(T.f, V.xm) + evalPoly(B.f, V.xm)) / 2);
    var yA = evalPoly(T.f, xm), yB = evalPoly(B.f, xm), m = Math.max(3, (yB - yA) * 0.12);
    // 띠 근처 점만으로 직선을 다시 맞춤(표 밖 글자 획이 섞여 곡선이 틀어진 경우 대비)
    var f = V.f;
    if (V.pts) {
      var near = V.pts.filter(function (p) { return p[0] >= yA - 3 * P.S && p[0] <= yB + 3 * P.S; });
      if (near.length >= 2) f = fitPoly(near, 1);
    }
    var y0 = Math.ceil(yA + m), y1 = Math.floor(yB - m), hit = 0, tot = 0, H = P.h, W = P.w;
    for (var y = y0; y <= y1; y++) {
      if (y < 0 || y >= H) continue;
      var xc = Math.round(evalPoly(f, y)), ok = 0;
      for (var dx = -3; dx <= 3 && !ok; dx++) { var x = xc + dx; if (x >= 0 && x < W && P.vmT[x * H + y]) ok = 1; }
      hit += ok; tot++;
    }
    return tot ? hit / tot : 0;
  }

  var TFRAC = { // 양식별 안쪽 세로선 위치(표본 4쪽에서 잰 값)
    SAIC: [0.039, 0.238, 0.275, 0.497, 0.530, 0.723, 0.751],
    TAIC: [0.045, 0.602, 0.735, 0.869],
    CDI1: [0.053, 0.099, 0.360, 0.404, 0.686, 0.731],
    CDI2: [0.053, 0.099, 0.360, 0.404, 0.686, 0.731]
  };
  Object.keys(TFRAC).forEach(function (k) { TEMPLATES[k].cols = TFRAC[k]; });

  function matchFracs(det, exp, tol) { // det·exp 오름차순 — 짝짓기
    var used = {}, pairs = [], i, j;
    for (i = 0; i < exp.length; i++) {
      var best = -1, bd = tol;
      for (j = 0; j < det.length; j++) { if (used[j]) continue; var d = Math.abs(det[j] - exp[i]); if (d <= bd) { bd = d; best = j; } }
      if (best >= 0) { used[best] = 1; pairs.push([i, best]); }
    }
    return pairs;
  }

  // ------------------------------------------------------------------ 표 찾기 + 양식 판별
  // 선 굵기(인쇄된 표 선은 가늘고, 종이 가장자리·그림자 경계는 굵게 나옴)
  function thickness(P, t, vertical) {
    var ws = [], n = 15, bin = P.bin, W = P.w, H = P.h;
    for (var k = 0; k < n; k++) {
      var u = Math.round((vertical ? t.y0 : t.x0) + ((vertical ? t.y1 : t.x1) - (vertical ? t.y0 : t.x0)) * (k + 0.5) / n);
      var c = Math.round(evalPoly(t.f, u)), p = -1, d, a, b;
      for (d = 0; d <= 2 && p < 0; d++) {
        var c1 = c + d, c2 = c - d;
        if (vertical) { if (u >= 0 && u < H && c1 >= 0 && c1 < W && bin[u * W + c1]) p = c1; else if (u >= 0 && u < H && c2 >= 0 && c2 < W && bin[u * W + c2]) p = c2; }
        else { if (u >= 0 && u < W && c1 >= 0 && c1 < H && bin[c1 * W + u]) p = c1; else if (u >= 0 && u < W && c2 >= 0 && c2 < H && bin[c2 * W + u]) p = c2; }
      }
      if (p < 0) continue;
      a = b = p;
      if (vertical) { while (a > 0 && bin[u * W + a - 1]) a--; while (b < W - 1 && bin[u * W + b + 1]) b++; }
      else { while (a > 0 && bin[(a - 1) * W + u]) a--; while (b < H - 1 && bin[(b + 1) * W + u]) b++; }
      ws.push(b - a + 1);
    }
    return ws.length >= 5 ? median(ws) : 99;
  }

  // 한 띠의 세로선 x 위치들(xs)을 양식의 열 경계 비율 F에 가장 잘 맞추기(넘치는 선·빠진 선 허용)
  function fitBand(xs, F, W) {
    var m = xs.length, k = F.length, best = null, i, j, p, q, t, u;
    for (i = 0; i < m; i++) for (j = i + 1; j < m; j++) for (p = 0; p < k; p++) for (q = p + 1; q < k; q++) {
      var beta = (xs[j] - xs[i]) / (F[q] - F[p]);
      if (beta < 0.4 * W || beta > 1.05 * W) continue;
      var alpha = xs[i] - beta * F[p], tol = 0.011 * beta, cnt = 0, res = 0, map = [], usedU = {};
      for (t = 0; t < k; t++) {
        var px = alpha + beta * F[t], bi = -1, bd = tol;
        for (u = 0; u < m; u++) { var dd = Math.abs(xs[u] - px); if (dd <= bd && !usedU[u]) { bd = dd; bi = u; } }
        map.push(bi);
        if (bi >= 0) { usedU[bi] = 1; cnt++; res += bd; }
      }
      var extra = 0;
      for (u = 0; u < m; u++) if (!usedU[u] && xs[u] > alpha + tol && xs[u] < alpha + beta - tol) extra++;
      var sc = cnt - 0.7 * extra - 0.5 * res / (tol * k);
      if (!best || sc > best.sc) best = { sc: sc, cnt: cnt, extra: extra, map: map, alpha: alpha, beta: beta };
    }
    return best;
  }

  function findTable(P) {
    var w = P.w, h = P.h;
    var H = P.hl.filter(function (t) { return t.len >= 0.4 * w && thickness(P, t, false) <= 8; }).sort(function (a, b) { return a.mid - b.mid; });
    var V = P.vl.filter(function (t) {
      if (t.len < 0.12 * h) return false;
      var x = evalPoly(t.f, (t.y0 + t.y1) / 2); t.xm = x;
      return x > 0.01 * w && x < 0.99 * w && thickness(P, t, true) <= 8;
    }).sort(function (a, b) { return a.xm - b.xm; });
    if (H.length < 6 || V.length < 3) return { ok: false, why: 'lines' };
    H.forEach(function (t) { t.xm = (t.x0 + t.x1) / 2; });
    var bands = [], i, j;
    for (i = 0; i + 1 < H.length; i++) {
      var T = H[i], B = H[i + 1], pres = [], xs = [], ht = B.mid - T.mid;
      if (ht >= 15) {
        for (j = 0; j < V.length; j++) {
          if (V[j].y1 < T.mid - P.S || V[j].y0 > B.mid + P.S) continue;
          if (coverage(P, T, B, V[j]) >= 0.6) { pres.push(j); xs.push(evalPoly(V[j].f, (T.mid + B.mid) / 2)); }
        }
      }
      bands.push({ i: i, T: T, B: B, pres: pres, xs: xs, ht: ht });
    }
    var cands = [];
    Object.keys(TEMPLATES).forEach(function (key) {
      var TT = TEMPLATES[key], F = [0].concat(TT.cols, [1]), k = F.length;
      var fits = bands.map(function (b) { return b.xs.length >= 3 ? fitBand(b.xs, F, w) : null; });
      var okb = fits.map(function (f) { return !!(f && f.cnt >= k - 1 && f.extra <= 1); });
      var rs = -1, re = -2, s = -1;
      for (i = 0; i <= bands.length; i++) {
        if (i < bands.length && okb[i]) { if (s < 0) s = i; }
        else if (s >= 0) { if (i - s > re - rs + 1) { rs = s; re = i - 1; } s = -1; }
      }
      if (rs < 0) return;
      // 열 경계별로 가장 많이 짝지어진 세로선
      var mapT = [];
      for (var t = 0; t < k; t++) {
        var votes = {};
        for (i = rs; i <= re; i++) { var mi = fits[i].map[t]; if (mi >= 0) { var vi = bands[i].pres[mi]; votes[vi] = (votes[vi] || 0) + 1; } }
        var bv = -1, bn = 0; Object.keys(votes).forEach(function (vk) { if (votes[vk] > bn) { bn = votes[vk]; bv = +vk; } });
        mapT.push(bn >= (re - rs + 1) * 0.5 ? bv : -1);
      }
      var sepHeader = null;
      if (rs > 0 && !okb[rs - 1]) { // 머리글 줄: 테두리 한쪽 이상 + 번호 칸 선이 있고 보기 칸 선은 없음
        var hb = bands[rs - 1], has = function (t) { return mapT[t] >= 0 && hb.pres.indexOf(mapT[t]) >= 0; };
        if ((has(0) || has(k - 1)) && has(1) && hb.ht < 2.5 * bands[rs].ht) sepHeader = hb;
      }
      var run = re - rs + 1, body;
      if (TT.headerSep) body = run; else if (TT.header) body = run - 1; else body = run;
      var rowS = body === TT.nBody ? 1 : Math.abs(body - TT.nBody) === 1 ? 0.5 : 0;
      var colS = 0; for (i = rs; i <= re; i++) colS += fits[i].cnt / k; colS /= run;
      var adj = 0;
      if (TT.headerSep) adj = sepHeader ? 0.05 : -0.15;
      else if (!TT.header) adj = sepHeader ? -0.15 : 0.05;
      cands.push({ key: key, score: 0.5 * colS + 0.5 * rowS + adj, colS: colS, rowS: rowS, rs: rs, re: re, mapT: mapT, sepHeader: sepHeader, fits: fits });
    });
    if (!cands.length) return { ok: false, why: 'grid' };
    cands.sort(function (a, b) { return b.score - a.score; });
    return { ok: true, bands: bands, H: H, V: V, cands: cands };
  }

  function classify(tb) { return tb.cands; }

  // 두 곡선을 비율 t로 섞은 새 곡선(세로선이면 x=f(y), 가로선이면 y=f(x))
  function blendCurve(A, B, t, from, to) {
    var pts = [];
    for (var i = 0; i <= 16; i++) {
      var u = from + (to - from) * i / 16;
      pts.push([u, evalPoly(A.f, u) * (1 - t) + evalPoly(B.f, u) * t]);
    }
    return { f: fitPoly(pts, 2) };
  }

  // 표의 최종 열 경계(양식의 열 수 + 1)와 문항 줄 확정
  function layout(tb, key) {
    var T = TEMPLATES[key], F = [0].concat(T.cols, [1]), k = F.length;
    var c = null; tb.cands.forEach(function (x) { if (x.key === key) c = x; });
    if (!c) return { key: key, ok: false, rows: [], bounds: [], note: 'no-grid' };
    var runBands = tb.bands.slice(c.rs, c.re + 1), rows = runBands.slice();
    if (!T.headerSep && T.header) rows = rows.slice(1);
    var yTop = (c.sepHeader || runBands[0]).T.mid - 4, yBot = runBands[runBands.length - 1].B.mid + 4;
    var map = {}, xL, xR, t;
    for (t = 0; t < k; t++) {
      if (c.mapT[t] < 0) continue;
      var v = tb.V[c.mapT[t]], pts = v.pts.filter(function (p) { return p[0] >= yTop - 40 && p[0] <= yBot + 40; });
      var f = pts.length >= 3 ? fitPoly(pts, 2) : v.f;
      map[t] = { f: f, xm: evalPoly(f, (yTop + yBot) / 2) };
    }
    // 빠진 경계: 짝지어진 이웃 사이를 비율로, 양 끝이 빠졌으면 띠별 맞춤값으로
    if (!map[0] || !map[k - 1]) {
      var al = 0, be = 0, n = 0;
      for (var bi = c.rs; bi <= c.re; bi++) { var ff = c.fits[bi]; if (ff) { al += ff.alpha; be += ff.beta; n++; } }
      al /= n; be /= n;
      [0, k - 1].forEach(function (tt) {
        if (map[tt]) return;
        // 가장 가까운 짝지어진 선을 평행 이동
        var near = null, nd = 1e9; Object.keys(map).forEach(function (mk) { var d = Math.abs(+mk - tt); if (d < nd) { nd = d; near = +mk; } });
        var dx = al + be * F[tt] - (al + be * F[near]);
        var src = map[near], pts2 = [];
        for (var q = 0; q <= 16; q++) { var yy = yTop + (yBot - yTop) * q / 16; pts2.push([yy, evalPoly(src.f, yy) + dx]); }
        map[tt] = { f: fitPoly(pts2, 2), synth: true };
      });
    }
    var bounds = [], missing = 0;
    for (t = 0; t < k; t++) {
      if (map[t]) { bounds.push(map[t]); if (map[t].synth) missing++; continue; }
      missing++;
      var a = t - 1; while (!map[a]) a--;
      var b = t + 1; while (!map[b]) b++;
      var nc = blendCurve(map[a], map[b], (F[t] - F[a]) / (F[b] - F[a]), yTop, yBot);
      nc.synth = true; bounds.push(nc);
    }
    xL = evalPoly(bounds[0].f, (yTop + yBot) / 2); xR = evalPoly(bounds[k - 1].f, (yTop + yBot) / 2);
    var note = '';
    if (rows.length !== T.nBody) {
      var fixed = reconcile(rows, T.nBody, { xL: xL, xR: xR });
      note = fixed ? 'rows-fixed' : 'rows-mismatch';
      if (fixed) rows = fixed;
    }
    return { key: key, bounds: bounds, rows: rows, missingCols: missing, note: note, ok: rows.length === T.nBody, yTop: yTop, yBot: yBot };
  }

  function reconcile(rows, n, tb) {
    rows = rows.slice();
    var guard = 0;
    while (rows.length !== n && guard++ < 6) {
      var hs = rows.map(function (r) { return r.B.mid - r.T.mid; }).sort(function (a, b) { return a - b; });
      var med = hs[hs.length >> 1], i, best = -1, bv;
      if (rows.length < n) { // 선 하나가 안 잡힘 → 가장 높은 줄을 반으로
        bv = 1.55 * med;
        for (i = 0; i < rows.length; i++) { var hh = rows[i].B.mid - rows[i].T.mid; if (hh >= bv) { bv = hh; best = i; } }
        if (best < 0) return null;
        var r = rows[best], mid = blendCurve(r.T, r.B, 0.5, tb.xL, tb.xR);
        mid.mid = (r.T.mid + r.B.mid) / 2;
        rows.splice(best, 1, { T: r.T, B: mid, pres: r.pres }, { T: mid, B: r.B, pres: r.pres });
      } else { // 가짜 선 → 가장 낮은 줄을 이웃과 합침
        bv = 0.6 * med;
        for (i = 0; i < rows.length; i++) { var h2 = rows[i].B.mid - rows[i].T.mid; if (h2 <= bv) { bv = h2; best = i; } }
        if (best < 0) return null;
        if (best + 1 < rows.length) rows.splice(best, 2, { T: rows[best].T, B: rows[best + 1].B, pres: rows[best].pres });
        else rows.splice(best - 1, 2, { T: rows[best - 1].T, B: rows[best].B, pres: rows[best].pres });
      }
    }
    return rows.length === n ? rows : null;
  }

  // 한 칸 안쪽(선에서 조금 떨어진 곳)의 어두운 픽셀 비율
  function cellInk(P, T, B, VL, VR, inset) {
    var tl = cross(T, VL), tr = cross(T, VR), bl = cross(B, VL), br = cross(B, VR);
    var cellH = ((bl.y - tl.y) + (br.y - tr.y)) / 2, cellW = ((tr.x - tl.x) + (br.x - bl.x)) / 2;
    var my = Math.max(3, cellH * inset), mx = Math.max(3, cellW * inset);
    var x0 = Math.max(0, Math.floor(Math.min(tl.x, bl.x))), x1 = Math.min(P.w - 1, Math.ceil(Math.max(tr.x, br.x)));
    var y0 = Math.max(0, Math.floor(Math.min(tl.y, tr.y))), y1 = Math.min(P.h - 1, Math.ceil(Math.max(bl.y, br.y)));
    var nx = x1 - x0 + 1, Tx = new Float32Array(nx), Bx = new Float32Array(nx), x, y;
    for (x = x0; x <= x1; x++) { Tx[x - x0] = evalPoly(T.f, x) + my; Bx[x - x0] = evalPoly(B.f, x) - my; }
    var ink = 0, area = 0, bin = P.bin, w = P.w;
    for (y = y0; y <= y1; y++) {
      var xl = Math.max(x0, Math.ceil(evalPoly(VL.f, y) + mx)), xr = Math.min(x1, Math.floor(evalPoly(VR.f, y) - mx));
      for (x = xl; x <= xr; x++) {
        var k = x - x0;
        if (y > Tx[k] && y < Bx[k]) { area++; ink += bin[y * w + x]; }
      }
    }
    return { ink: ink, area: area, r: area ? ink / area : 0, w: cellW, h: cellH };
  }

  // CDI: 칸 가운데 인쇄된 ⓪①② 원 안쪽(inn)과 바깥쪽(out) 잉크를 따로 잰다
  function circleInk(P, T, B, VL, VR) {
    var tl = cross(T, VL), tr = cross(T, VR), bl = cross(B, VL), br = cross(B, VR);
    var cx = (tl.x + tr.x + bl.x + br.x) / 4, cy = (tl.y + tr.y + bl.y + br.y) / 4;
    var cw = ((tr.x - tl.x) + (br.x - bl.x)) / 2, ch = ((bl.y - tl.y) + (br.y - tr.y)) / 2;
    var R = 0.30 * cw, R2 = R * R, mx = Math.max(3, cw * 0.1), my = Math.max(3, ch * 0.1);
    var x0 = Math.max(0, Math.floor(Math.min(tl.x, bl.x))), x1 = Math.min(P.w - 1, Math.ceil(Math.max(tr.x, br.x)));
    var y0 = Math.max(0, Math.floor(Math.min(tl.y, tr.y))), y1 = Math.min(P.h - 1, Math.ceil(Math.max(bl.y, br.y)));
    var nx = x1 - x0 + 1, Tx = new Float32Array(nx), Bx = new Float32Array(nx), x, y;
    for (x = x0; x <= x1; x++) { Tx[x - x0] = evalPoly(T.f, x) + my; Bx[x - x0] = evalPoly(B.f, x) - my; }
    var oi = 0, oa = 0, ii = 0, ia = 0, bin = P.bin, w = P.w;
    for (y = y0; y <= y1; y++) {
      var xl = Math.max(x0, Math.ceil(evalPoly(VL.f, y) + mx)), xr = Math.min(x1, Math.floor(evalPoly(VR.f, y) - mx));
      for (x = xl; x <= xr; x++) {
        var k = x - x0;
        if (y <= Tx[k] || y >= Bx[k]) continue;
        var dx = x - cx, dy = y - cy, v = bin[y * w + x];
        if (dx * dx + dy * dy > R2) { oa++; oi += v; } else { ia++; ii += v; }
      }
    }
    var a = oa + ia;
    return { ink: oi + ii, area: a, r: a ? (oi + ii) / a : 0, inn: ia ? ii / ia : 0, out: oa ? oi / oa : 0, w: cw, h: ch };
  }

  function measure(P, lay) {
    var T = TEMPLATES[lay.key], isCDI = T.test === 'CDI';
    return lay.rows.map(function (row) {
      return T.opt.map(function (o) {
        var VL = lay.bounds[o[0]], VR = lay.bounds[o[0] + 1];
        return isCDI ? circleInk(P, row.T, row.B, VL, VR) : cellInk(P, row.T, row.B, VL, VR, 0.1);
      });
    });
  }

  function median(a) { if (!a.length) return 0; var s = a.slice().sort(function (p, q) { return p - q; }); return s[s.length >> 1]; }
  function pct(a, p) { if (!a.length) return 0; var s = a.slice().sort(function (x, y) { return x - y; }); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }

  var MREF = { SAIC: 0.10, TAIC: 0.045, CDI: 0.10 }; // 보통 표시 하나의 점수(표본 기준)
  // '표시 없음' 기준: 그 쪽의 보통 표시(M)에 대한 비율과 빈 칸 잡음 바닥값(칸 면적 대비 잉크 비율)
  var DPAR = { SAIC: { none: 0.33, abs: 0.022, other: 0.7 }, TAIC: { none: 0.12, abs: 0.008, other: 0.7 }, CDI: { none: 0.21, abs: 0.015, other: 0.95 } };
  // CDI 역순 문항(검사지에서 번호에 밑줄): 왼쪽부터 ②①⓪ 순서로 인쇄됨
  var CDI_REV = { 2: 1, 5: 1, 7: 1, 8: 1, 10: 1, 11: 1, 13: 1, 15: 1, 16: 1, 18: 1, 21: 1, 24: 1, 25: 1 };

  // 줄마다 어느 보기에 표시했는지와 확실한 정도
  function decide(key, cells) {
    var T = TEMPLATES[key], isCDI = T.test === 'CDI', sc;
    if (isCDI) {
      // 칸마다 인쇄된 숫자(⓪①②)가 양식으로 정해져 있음 — 숫자별로 '빈 칸' 잉크 기준을 따로 잡는다
      var glyph = function (i, j) { return CDI_REV[T.first + i] ? 2 - j : j; };
      var pre = cells.map(function (r) { return r.map(function (c) { return c.inn + 2 * c.out; }); });
      var rest = [[], [], []], pooled = [];
      pre.forEach(function (r, i) {
        var o = [0, 1, 2].sort(function (a, b) { return r[b] - r[a]; }), top = cells[i][o[0]];
        // 확실히 표시된 칸(원 밖까지 획이 나가거나 원 안 잉크가 뚜렷이 많은 칸)만 기준 계산에서 뺀다
        var marked = top.out > 0.003 || top.inn - cells[i][o[1]].inn > 0.04;
        r.forEach(function (v, j) { if (!(marked && j === o[0])) { rest[glyph(i, j)].push(cells[i][j].inn); pooled.push(cells[i][j].inn); } });
      });
      var b1 = rest[1].length >= 3 ? median(rest[1]) : median(pooled);
      var base = [rest[0].length >= 3 ? median(rest[0]) : b1, b1, rest[2].length >= 3 ? median(rest[2]) : b1 * 1.12];
      sc = cells.map(function (r, i) { return r.map(function (c, j) { return Math.max(0, c.inn - base[glyph(i, j)]) + 2 * c.out; }); });
    } else {
      var all = []; cells.forEach(function (r) { r.forEach(function (c) { all.push(c.r); }); });
      var nb = pct(all, 0.25);
      sc = cells.map(function (r) { return r.map(function (c) { return Math.max(0, c.r - nb); }); });
    }
    var tops = sc.map(function (r) { return Math.max.apply(null, r); });
    var ref = MREF[T.test], M = Math.max(median(tops), 0.35 * ref), Q = DPAR[T.test];
    var noneThr = Math.max(Q.none * M, Q.abs);
    return sc.map(function (r) {
      var order = [0, 1, 2].sort(function (a, b) { return r[b] - r[a]; });
      var s1 = r[order[0]], s2 = r[order[1]], st;
      if (s1 < noneThr) st = 'none';
      else if (s2 >= noneThr && s2 >= 0.5 * s1) st = 'double';
      else if (s1 < 1.6 * noneThr || s2 >= Q.other * noneThr || s2 >= 0.35 * s1) st = 'check';
      else st = 'ok';
      var why = st === 'check' ? (s1 < 1.6 * noneThr ? 'weak' : 'other') : '';
      return { pick: st === 'none' ? null : order[0], status: st, why: why, score: r.map(function (v) { return +(v / M).toFixed(3); }), conf: s1 > 0 ? +(1 - s2 / s1).toFixed(3) : 0 };
    });
  }

  // ------------------------------------------------------------------ 한 쪽 분석(회전 자동 시도)
  function analyzeOnce(g, w, h) {
    var P = prepare(g, w, h), tb = findTable(P);
    if (!tb.ok) return { ok: false, why: tb.why, score: 0 };
    var cl = classify(tb), best = cl[0];
    var lay = layout(tb, best.key);
    if (!lay.rows.length) return { ok: false, why: 'grid', score: 0 };
    var cells = measure(P, lay), dec = decide(best.key, cells);
    var score = best.score - (lay.ok ? 0 : 0.3) - (cl[1] && cl[1].score > best.score - 0.08 ? 0.1 : 0);
    return { ok: true, key: best.key, score: score, cls: cl, tb: tb, lay: lay, cells: cells, dec: dec, P: P };
  }

  function analyze(g, w, h, opts) {
    opts = opts || {};
    var tries = opts.rot != null ? [opts.rot] : [0, 180, 90, 270], best = null;
    for (var i = 0; i < tries.length; i++) {
      var r = rotateGray(g, w, h, tries[i]);
      var a = analyzeOnce(r.g, r.w, r.h);
      a.rot = tries[i]; a.w = r.w; a.h = r.h;
      if (!best || a.score > best.score) best = a;
      if (a.ok && a.score >= 0.8 && a.lay.ok) break;
    }
    if (opts.key && best.ok && best.key !== opts.key) { // 사용자가 종류를 고른 경우
      var lay2 = layout(best.tb, opts.key);
      if (lay2.rows.length) {
        best.key = opts.key; best.lay = lay2;
        best.cells = measure(best.P, lay2); best.dec = decide(opts.key, best.cells);
      } else { best.ok = false; best.why = 'grid'; }
    }
    best.confident = !!(best.ok && best.score >= 0.75 && best.lay.ok);
    return best;
  }

  // ------------------------------------------------------------------ 확인 화면용: 한 줄을 반듯하게 펴서 잘라내기
  // rgba: 분석과 같은 방향·크기의 컬러 이미지. 반환: {data,w,h, zones:[[x0,x1]...]} (zones는 보기별 가로 범위, 0~1)
  function rectifyRow(rgba, W, H, a, rowIdx, outScale, pad) {
    var lay = a.lay, row = lay.rows[rowIdx], b = lay.bounds, T = TEMPLATES[lay.key];
    pad = pad == null ? 0.18 : pad;
    var top = [], bot = [], i;
    for (i = 0; i < b.length; i++) { top.push(cross(row.T, b[i])); bot.push(cross(row.B, b[i])); }
    var widths = [], tw = 0;
    for (i = 0; i + 1 < b.length; i++) { var wd = (top[i + 1].x - top[i].x + bot[i + 1].x - bot[i].x) / 2; widths.push(wd); tw += wd; }
    var hgt = (bot[0].y - top[0].y + bot[b.length - 1].y - top[b.length - 1].y) / 2;
    var ow = Math.max(40, Math.round(tw * outScale)), coreH = Math.max(8, Math.round(hgt * outScale));
    var padPx = Math.round(coreH * pad), oh = coreH + 2 * padPx;
    var out = new Uint8ClampedArray(ow * oh * 4), ox = 0, seg = [];
    var acc = 0;
    for (i = 0; i < widths.length; i++) { seg.push(acc / tw); acc += widths[i]; }
    seg.push(1);
    for (var X = 0; X < ow; X++) {
      var u = (X + 0.5) / ow, k = 0;
      while (k < widths.length - 1 && u > seg[k + 1]) k++;
      var s = (u - seg[k]) / (seg[k + 1] - seg[k]);
      var xt = top[k].x + (top[k + 1].x - top[k].x) * s, xb = bot[k].x + (bot[k + 1].x - bot[k].x) * s;
      var yt = evalPoly(row.T.f, xt), yb = evalPoly(row.B.f, xb);
      for (var Y = 0; Y < oh; Y++) {
        var t = (Y + 0.5 - padPx) / coreH;
        var sx = xt + (xb - xt) * t, sy = yt + (yb - yt) * t;
        var x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0, o = (Y * ow + X) * 4;
        if (x0 < 0 || y0 < 0 || x0 + 1 >= W || y0 + 1 >= H) { out[o] = out[o + 1] = out[o + 2] = 255; out[o + 3] = 255; continue; }
        var p00 = (y0 * W + x0) * 4, p10 = p00 + 4, p01 = p00 + W * 4, p11 = p01 + 4;
        for (var c = 0; c < 3; c++) {
          out[o + c] = (rgba[p00 + c] * (1 - fx) + rgba[p10 + c] * fx) * (1 - fy) + (rgba[p01 + c] * (1 - fx) + rgba[p11 + c] * fx) * fy;
        }
        out[o + 3] = 255;
      }
    }
    var zones = T.opt.map(function (o) { return [seg[o[1]], seg[o[2] + 1]]; });
    var marks = T.opt.map(function (o) { return [seg[o[0]], seg[o[0] + 1]]; });
    return { data: out, w: ow, h: oh, zones: zones, marks: marks, padTop: padPx / oh, padBot: padPx / oh, numZone: [seg[0], seg[1]] };
  }

  // 표 아래 '검사자 작성란'(손으로 쓴 총점) 부분의 사각형 — 원본 좌표
  function totalBox(a) {
    var lay = a.lay, last = lay.rows[lay.rows.length - 1], b = lay.bounds;
    var bl = cross(last.B, b[0]), br = cross(last.B, b[b.length - 1]);
    var y0 = Math.max(bl.y, br.y) + 4, y1 = Math.min(a.h, y0 + 0.13 * a.h);
    // 표 아래 작은 상자(검사자 작성란)의 가로선을 찾아 그 아래까지만
    var firstLine = 1e9, lastLine = -1;
    (a.tb.H || []).forEach(function (t) { if (t.mid > y0 + 8 && t.mid < y0 + 0.2 * a.h) { lastLine = Math.max(lastLine, t.mid); firstLine = Math.min(firstLine, t.mid); } });
    if (lastLine > 0 && lastLine - firstLine > 20) { y0 = Math.max(y0, firstLine - 12); y1 = Math.min(a.h, lastLine + 14); }
    else if (lastLine > 0) y1 = Math.min(a.h, lastLine + 14);
    if (y1 - y0 < 30) return null;
    return { x: Math.max(0, bl.x - 12), y: y0, w: Math.min(a.w, br.x + 12) - Math.max(0, bl.x - 12), h: y1 - y0 };
  }

  return {
    WORK_W: WORK_W, TEMPLATES: TEMPLATES,
    toGray: toGray, rotateGray: rotateGray, binarize: binarize, hRuns: hRuns, transpose: transpose,
    fitPoly: fitPoly, evalPoly: evalPoly, slopePoly: slopePoly, trackLines: trackLines, prepare: prepare,
    cross: cross, coverage: coverage, findTable: findTable, classify: classify, matchFracs: matchFracs, fitBand: fitBand, thickness: thickness,
    layout: layout, measure: measure, cellInk: cellInk, circleInk: circleInk, blendCurve: blendCurve,
    decide: decide, analyze: analyze, CDI_REV: CDI_REV, rectifyRow: rectifyRow, totalBox: totalBox
  };
});
