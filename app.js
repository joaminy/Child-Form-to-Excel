{
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const TESTS = ['CDI', 'SAIC', 'TAIC'];
  const INFO = {
    CDI: { ko: '아동우울척도', n: 27, col: 'C', range: 'C3:C29' },
    SAIC: { ko: '소아상태불안척도', n: 20, col: 'D', range: 'D3:D22' },
    TAIC: { ko: '소아특성불안척도', n: 20, col: 'E', range: 'E3:E22' }
  };
  const REV = OMR.CDI_REV;
  const KEY_LABEL = { SAIC: 'SAIC', TAIC: 'TAIC', CDI1: 'CDI 1~13번', CDI2: 'CDI 14~27번' };
  const SEV_CLASS = { '문제없음': 's0', '경도': 's1', '중등도': 's2', '고도': 's3' };
  const WHY = { ok: '확실', check: '확인 필요', double: '두 칸에 표시', none: '표시를 찾지 못함', done: '확인함', empty: '입력 전' };
  const WHY_CHECK = { weak: '표시가 흐립니다', other: '다른 칸에도 흔적이 있습니다' };

  const S = {
    pages: [], edits: { CDI: {}, SAIC: {}, TAIC: {} }, keep: {}, manual: {},
    onlyFlag: { CDI: true, SAIC: true, TAIC: true }, busy: false, tpl: 'builtin', ownFile: null, ownName: '', armed: false
  };
  let seq = 0, DL = null, inClaude = false;

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sleep = ms => new Promise(r => setTimeout(r, ms || 0));
  const openDlg = d => { try { d.showModal(); } catch (e) { d.setAttribute('open', ''); } };
  function toast(t, ms) {
    const el = $('#toast'); el.textContent = t; el.hidden = false;
    clearTimeout(toast.h); toast.h = setTimeout(() => { el.hidden = true; }, ms || 3500);
  }
  function scoreOf(test, item, j) { if (j == null) return null; return test === 'CDI' ? (REV[item] ? 2 - j : j) : j + 1; }
  function optLabels(test, item) {
    if (test === 'TAIC') return ['1점 · 거의 없다', '2점 · 때로', '3점 · 자주'];
    if (test === 'SAIC') return ['1점 · 왼쪽', '2점 · 가운데', '3점 · 오른쪽'];
    return REV[item] ? ['② 2점', '① 1점', '⓪ 0점'] : ['⓪ 0점', '① 1점', '② 2점'];
  }
  function itemsOfKey(key) { const T = OMR.TEMPLATES[key]; const a = []; for (let i = 0; i < T.nBody; i++) a.push(T.first + i); return { test: T.test, items: a }; }

  // ---------------------------------------------------------------- 파일 → 쪽
  async function addFiles(list) {
    const files = Array.from(list || []);
    if (!files.length) return;
    let bad = 0;
    for (const f of files) {
      const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
      const isImg = /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif|bmp|gif|tiff?)$/i.test(f.name);
      if (isPdf) {
        if (!window.pdfjsLib) { toast('PDF를 읽는 도구를 불러오지 못했습니다. 인터넷 연결을 확인한 뒤 다시 열어 주세요. 사진 파일은 바로 쓸 수 있습니다.', 7000); continue; }
        try {
          const doc = await pdfjsLib.getDocument({ data: new Uint8Array(await f.arrayBuffer()), isEvalSupported: false }).promise;
          for (let n = 1; n <= doc.numPages; n++) S.pages.push(newPage({ type: 'pdf', doc, num: n }, doc.numPages > 1 ? `${f.name} · ${n}쪽` : f.name));
        } catch (e) { console.error(e); toast(`PDF를 열지 못했습니다: ${f.name}`, 6000); }
      } else if (isImg) S.pages.push(newPage({ type: 'img', file: f }, f.name));
      else bad++;
    }
    if (bad) toast('PDF와 사진 파일만 올릴 수 있습니다.', 4000);
    S.armed = false;
    renderPages(); processQueue();
  }
  function newPage(src, name) { return { id: ++seq, src, name, status: 'wait', keyOv: '', rotForce: null, res: null, thumb: null, view: null, msg: '' }; }

  async function sourceCanvas(src) {
    let c, w, h;
    if (src.type === 'pdf') {
      const page = await src.doc.getPage(src.num), v1 = page.getViewport({ scale: 1 });
      const sc = OMR.WORK_W / Math.min(v1.width, v1.height); // 짧은 변을 분석 크기에 맞춤(옆으로 누운 쪽도 같은 해상도)
      const vp = page.getViewport({ scale: sc });
      c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      page.cleanup();
      return c;
    }
    let bmp;
    try { bmp = await createImageBitmap(src.file, { imageOrientation: 'from-image' }); }
    catch (e) {
      bmp = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('img')); im.src = URL.createObjectURL(src.file); });
    }
    w = bmp.width; h = bmp.height;
    const sc = OMR.WORK_W / Math.min(w, h);
    c = document.createElement('canvas'); c.width = Math.round(w * sc); c.height = Math.round(h * sc);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close(); else if (bmp.src) URL.revokeObjectURL(bmp.src);
    return c;
  }
  function rotateCanvas(c, rot) {
    if (!rot) return c;
    const r = document.createElement('canvas'), q = rot === 90 || rot === 270;
    r.width = q ? c.height : c.width; r.height = q ? c.width : c.height;
    const x = r.getContext('2d', { willReadFrequently: true });
    x.translate(r.width / 2, r.height / 2); x.rotate(rot * Math.PI / 180); x.drawImage(c, -c.width / 2, -c.height / 2);
    return r;
  }
  function blobUrl(canvas, q) { return new Promise(res => canvas.toBlob(b => res(b ? URL.createObjectURL(b) : null), 'image/jpeg', q || 0.85)); }
  async function scaledUrl(c, width, q) {
    const s = Math.min(1, width / c.width), t = document.createElement('canvas');
    t.width = Math.round(c.width * s); t.height = Math.round(c.height * s);
    const x = t.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, t.width, t.height);
    const u = await blobUrl(t, q); t.width = t.height = 0; return u;
  }
  async function dataUrl(data, w, h) {
    const t = document.createElement('canvas'); t.width = w; t.height = h;
    t.getContext('2d').putImageData(new ImageData(data, w, h), 0, 0);
    const u = await blobUrl(t, 0.86); t.width = t.height = 0; return u;
  }
  async function cropUrl(c, b) {
    const t = document.createElement('canvas'); t.width = Math.round(b.w); t.height = Math.round(b.h);
    t.getContext('2d').drawImage(c, b.x, b.y, b.w, b.h, 0, 0, t.width, t.height);
    const u = await blobUrl(t, 0.86); t.width = t.height = 0; return u;
  }
  function freeRes(p) {
    if (p.res) { p.res.rows.forEach(r => URL.revokeObjectURL(r.url)); if (p.res.totalUrl) URL.revokeObjectURL(p.res.totalUrl); }
    if (p.thumb) URL.revokeObjectURL(p.thumb); if (p.view) URL.revokeObjectURL(p.view);
    p.res = null; p.thumb = null; p.view = null;
  }
  function clearEditsFor(key) {
    if (!key) return;
    const { test, items } = itemsOfKey(key);
    items.forEach(i => { delete S.edits[test][i]; delete S.keep[test + i]; });
  }

  async function processPage(p) {
    const oldKey = p.res && p.res.key;
    const c = await sourceCanvas(p.src);
    freeRes(p); clearEditsFor(oldKey);
    if (p.keyOv === 'skip') {
      p.thumb = await scaledUrl(rotateCanvas(c, p.rotForce || 0), 320, 0.8); p.status = 'skip'; c.width = c.height = 0; return;
    }
    const id = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
    const g = OMR.toGray(id.data, c.width, c.height);
    const opts = {};
    if (p.rotForce != null) opts.rot = p.rotForce;
    if (p.keyOv) opts.key = p.keyOv;
    await sleep(0);
    const a = OMR.analyze(g, c.width, c.height, opts);
    const rc = rotateCanvas(c, a.rot || 0);
    p.thumb = await scaledUrl(rc, 320, 0.8);
    p.view = await scaledUrl(rc, 1100, 0.85);
    p.rotNow = a.rot || 0;
    let fail = '';
    if (!a.ok) fail = p.keyOv ? '고른 종류의 표를 찾지 못했습니다' : '검사지 표를 찾지 못했습니다';
    else if (!a.lay.ok) fail = '표의 줄 수가 양식과 달라 읽지 않았습니다';
    else if (!a.confident && !p.keyOv) { fail = '어떤 검사지인지 확실하지 않습니다 — 종류를 골라 주세요'; p.guess = a.key; }
    if (fail) { p.status = 'fail'; p.msg = fail; c.width = c.height = 0; if (rc !== c) rc.width = rc.height = 0; return; }
    const rd = rc.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, rc.width, rc.height).data;
    const rows = [];
    for (let k = 0; k < a.lay.rows.length; k++) {
      const r = OMR.rectifyRow(rd, rc.width, rc.height, a, k, 0.8, 0.16);
      rows.push({ url: await dataUrl(r.data, r.w, r.h), w: r.w, h: r.h, zones: r.zones, dec: a.dec[k] });
      if (k % 5 === 4) await sleep(0);
    }
    const tb = OMR.totalBox(a);
    const totalUrl = tb ? await cropUrl(rc, tb) : null;
    p.res = { key: a.key, rot: a.rot || 0, confident: a.confident, rows, totalUrl, note: a.lay.note, rowsOk: a.lay.ok };
    p.status = 'ok';
    clearEditsFor(a.key);
    c.width = c.height = 0; if (rc !== c) rc.width = rc.height = 0;
  }

  async function processQueue() {
    if (S.busy) return;
    S.busy = true;
    try {
      for (;;) {
        const p = S.pages.find(x => x.status === 'wait');
        if (!p) break;
        p.status = 'busy'; renderPages();
        const done = S.pages.filter(x => x.status !== 'wait' && x.status !== 'busy').length;
        $('#upStatus').textContent = `${S.pages.length}쪽 중 ${done + 1}번째 쪽을 읽는 중…`;
        await sleep(30);
        try { await processPage(p); }
        catch (e) { console.error(e); p.status = 'fail'; p.msg = '이 쪽을 읽지 못했습니다'; }
        renderPages(); renderAll();
      }
    } finally {
      S.busy = false;
      renderPages(); renderAll();
      const flagged = countFlags();
      if (S.pages.length) {
        const fails = S.pages.filter(p => p.status === 'fail').length;
        $('#upStatus').textContent = `${S.pages.length}쪽 읽기 끝` + (fails ? ` · ${fails}쪽은 종류를 확인해 주세요` : '') + (flagged ? ` · 확인할 문항 ${flagged}개` : ' · 확인할 문항 없음');
        if (!S.scrolled && !fails) { S.scrolled = true; $('#stepReview').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); }
      }
    }
  }

  // ---------------------------------------------------------------- 쪽 목록
  function renderPages() {
    const box = $('#pages');
    $('#btnReset').hidden = !S.pages.length;
    const dupCount = {};
    S.pages.forEach(p => { if (p.status === 'ok') dupCount[p.res.key] = (dupCount[p.res.key] || 0) + 1; });
    box.innerHTML = S.pages.map(p => {
      let chip;
      if (p.status === 'wait') chip = '<span class="chip">기다리는 중</span>';
      else if (p.status === 'busy') chip = '<span class="chip busy">읽는 중…</span>';
      else if (p.status === 'skip') chip = '<span class="chip">건너뜀</span>';
      else if (p.status === 'fail') chip = `<span class="chip bad">${esc(p.msg || '알아보지 못함')}</span>`;
      else {
        const k = p.res.key, dup = dupCount[k] > 1, warn = dup || !p.res.confident || !p.res.rowsOk;
        chip = `<span class="chip ${warn ? 'warn' : 'ok'}">${esc(KEY_LABEL[k])}${dup ? ' · 같은 쪽 2장' : !p.res.rowsOk ? ' · 줄 수 확인' : !p.res.confident ? ' · 종류 확인' : ''}</span>`;
      }
      const busy = p.status === 'busy' || p.status === 'wait';
      const sel = ['', 'SAIC', 'TAIC', 'CDI1', 'CDI2', 'skip'].map(v => `<option value="${v}"${p.keyOv === v ? ' selected' : ''}>${v === '' ? '종류 자동' : v === 'skip' ? '이 쪽 건너뛰기' : KEY_LABEL[v] + (p.status === 'fail' && p.guess === v && !p.keyOv ? ' (추정)' : '')}</option>`).join('');
      return `<div class="page" data-id="${p.id}">
        <button type="button" class="thumb" data-act="view" data-id="${p.id}" aria-label="${esc(p.name)} 크게 보기">${p.thumb ? `<img src="${p.thumb}" alt="">` : ''}</button>
        <div class="meta">${chip}<span class="nm" title="${esc(p.name)}">${esc(p.name)}</span>
          <select data-act="kind" data-id="${p.id}" aria-label="검사 종류"${busy ? ' disabled' : ''}>${sel}</select>
          <div class="ctl"><button type="button" class="btn small" data-act="rot" data-id="${p.id}"${busy ? ' disabled' : ''} aria-label="90도 회전해서 다시 읽기">↻ 회전</button>
          <button type="button" class="btn small" data-act="del" data-id="${p.id}"${busy ? ' disabled' : ''}>빼기</button></div>
        </div></div>`;
    }).join('');
  }

  // ---------------------------------------------------------------- 응답 모으기
  function collect() {
    const A = { CDI: {}, SAIC: {}, TAIC: {} }, totalCrop = {}, has = {};
    S.pages.forEach(p => {
      if (p.status !== 'ok' || !p.res) return;
      const T = OMR.TEMPLATES[p.res.key];
      has[T.test] = true;
      p.res.rows.forEach((row, k) => { A[T.test][T.first + k] = { row, dec: row.dec, page: p }; });
      if (p.res.totalUrl && (p.res.key !== 'CDI1')) totalCrop[T.test] = p.res.totalUrl;
    });
    TESTS.forEach(t => { if (S.manual[t]) has[t] = true; });
    return { A, totalCrop, has };
  }
  function finalOf(test, item, a) {
    const e = S.edits[test][item];
    if (e) return { v: e.v, st: 'done' };
    if (!a) return { v: null, st: 'empty' };
    return { v: a.dec.pick, st: a.dec.status, why: a.dec.why };
  }
  const isFlag = st => st === 'check' || st === 'double' || st === 'none' || st === 'empty';
  function summary(test, C) {
    const n = INFO[test].n, list = [];
    let total = 0, missing = 0, flags = 0;
    for (let i = 1; i <= n; i++) {
      const a = C.A[test][i], f = finalOf(test, i, a), sc = scoreOf(test, i, f.v);
      if (sc == null) missing++; else total += sc;
      if (isFlag(f.st)) flags++;
      list.push({ item: i, a, f, sc });
    }
    return { list, total, missing, flags, sev: XL.severity(test, total) };
  }
  function countFlags() { const C = collect(); let n = 0; TESTS.forEach(t => { if (C.has[t]) n += summary(t, C).flags; }); return n; }

  // ---------------------------------------------------------------- 확인 화면
  function renderReview() {
    const C = collect(), box = $('#review');
    if (!TESTS.some(t => C.has[t])) {
      box.innerHTML = `<div class="empty-note">검사지를 올리면 여기에 문항별 결과가 나옵니다. 검사지가 없어도 아래에서 직접 입력할 수 있습니다.
        <div class="opts" style="margin-top:10px">${TESTS.map(t => `<button type="button" class="btn small" data-act="manual" data-t="${t}">${t} 직접 입력</button>`).join('')}</div></div>`;
      return;
    }
    box.innerHTML = TESTS.map(test => {
      if (!C.has[test]) return `<div class="test"><div class="test-h"><h3>${test}<small>${INFO[test].ko}</small></h3><span class="hint">올리지 않았습니다</span></div>
        <div class="test-b"><div><button type="button" class="btn small" data-act="manual" data-t="${test}">직접 입력하기</button></div></div></div>`;
      const sm = summary(test, C), only = S.onlyFlag[test] && sm.flags > 0;
      const shown = sm.list.filter(x => !only || isFlag(x.f.st) || S.keep[test + x.item]);
      const note44 = test === 'TAIC' && sm.total === 44 ? '<p class="hint">참고: 엑셀 판정식은 44점을 \'경도\'로 내지만, 같은 시트의 절단점 표에는 44점이 moderate(44~48)로 적혀 있습니다.</p>' : '';
      return `<div class="test" id="test-${test}">
        <div class="test-h"><h3>${test}<small>${INFO[test].ko} · ${INFO[test].n}문항</small></h3>
          <div class="score"><span>총점</span><b>${sm.total}</b><span class="sev ${SEV_CLASS[sm.sev]}">${sm.sev}</span></div></div>
        <div class="test-b">
          <div class="counts">${sm.flags ? `<span class="chip warn">확인할 문항 ${sm.flags}개</span>` : '<span class="chip ok">확인할 문항 없음</span>'}${sm.missing ? `<span class="chip bad">무응답 ${sm.missing}개 (엑셀 합계에서 0점)</span>` : ''}</div>
          ${note44}
          ${C.totalCrop[test] ? `<div class="cmp"><span>검사지에 손으로 쓴 총점(검사자 작성란) — 앱 총점 <b>${sm.total}</b>과 비교해 보세요</span><img src="${C.totalCrop[test]}" alt="검사자 작성란"></div>` : ''}
          <div class="grid" aria-label="문항별 점수">${sm.list.map(x => `<button type="button" class="cell st-${x.f.st}" data-act="goto" data-t="${test}" data-i="${x.item}" aria-label="${x.item}번 ${x.sc == null ? '무응답' : x.sc + '점'} ${WHY[x.f.st]}"><span>${x.item}</span><b>${x.sc == null ? '–' : x.sc}</b></button>`).join('')}</div>
          <div class="tools"><label class="switch"><input type="checkbox" data-act="only" data-t="${test}"${S.onlyFlag[test] ? ' checked' : ''}> 확인 필요한 문항만 보기</label>
            ${sm.flags > 1 && shown.some(x => x.f.st === 'check') ? `<button type="button" class="btn small" data-act="okall" data-t="${test}">주황 표시 모두 맞음</button>` : ''}</div>
          ${!sm.flags && S.onlyFlag[test] ? '<div class="allgood">모든 문항을 확실하게 읽었습니다. 필요하면 위 번호 칸을 눌러 원본과 비교할 수 있습니다.</div>' : ''}
          <div class="items">${(S.onlyFlag[test] && !sm.flags ? sm.list.filter(x => S.keep[test + x.item]) : shown).map(x => itemHtml(test, x)).join('')}</div>
        </div></div>`;
    }).join('');
  }

  function itemHtml(test, x) {
    const { item, a, f, sc } = x, L = optLabels(test, item), st = f.st;
    let why = WHY[st];
    if (st === 'check' && f.why) why = WHY_CHECK[f.why];
    const strip = a ? `<div class="strip" style="aspect-ratio:${a.row.w}/${a.row.h}"><img src="${a.row.url}" alt="${test} ${item}번 문항 원본" loading="lazy">
      ${a.row.zones.map((z, j) => `<button type="button" class="zone${f.v === j ? ' sel' : ''}" data-act="pick" data-t="${test}" data-i="${item}" data-j="${j}" style="left:${(z[0] * 100).toFixed(2)}%;width:${((z[1] - z[0]) * 100).toFixed(2)}%" aria-label="${item}번 ${esc(L[j])} 고르기"></button>`).join('')}</div>` : '';
    const opts = L.map((l, j) => `<button type="button" class="opt" data-act="pick" data-t="${test}" data-i="${item}" data-j="${j}" aria-pressed="${f.v === j}">${esc(l)}</button>`).join('')
      + `<button type="button" class="opt" data-act="pick" data-t="${test}" data-i="${item}" data-j="-1" aria-pressed="${st === 'done' && f.v == null}">무응답</button>`
      + (st === 'check' || st === 'double' ? `<button type="button" class="opt ok" data-act="ok" data-t="${test}" data-i="${item}">맞음</button>` : '');
    return `<div class="item st-${st}" id="it-${test}-${item}">
      <div class="item-h"><span class="no">${item}번</span>${test === 'CDI' && REV[item] ? '<span class="rev">역순 문항</span>' : ''}<span class="why">${esc(why)}</span><span class="pts">${sc == null ? '무응답' : sc + '점'}</span></div>
      ${strip}<div class="opts">${opts}</div></div>`;
  }

  // ---------------------------------------------------------------- 저장 화면
  function defaultName() {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    return `CDI_SAIC_TAIC_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
  }
  function renderPlan() {
    const C = collect();
    $('#plan').innerHTML = TESTS.map(t => {
      if (!C.has[t]) return `<li><b>${t}</b><span class="hint">올리지 않음 — ${S.tpl === 'own' ? '내 엑셀의 값을 그대로 둡니다' : '빈칸으로 남습니다'}</span></li>`;
      const sm = summary(t, C);
      return `<li><b>${t}</b><span>${INFO[t].n}문항 → ${INFO[t].range} · 총점 ${sm.total} · ${sm.sev}${sm.missing ? ` · 무응답 ${sm.missing}` : ''}${sm.flags ? ` · <span style="color:var(--warn)">확인할 문항 ${sm.flags}</span>` : ''}</span></li>`;
    }).join('');
    const any = TESTS.some(t => C.has[t]);
    $('#btnSave').disabled = !any || S.busy;
    if (!$('#fname').value) $('#fname').value = defaultName();
  }
  function renderAll() { renderReview(); renderPlan(); }

  function answersForExcel() {
    const C = collect(), out = {};
    TESTS.forEach(t => {
      if (!C.has[t]) return;
      const arr = [];
      for (let i = 1; i <= INFO[t].n; i++) arr.push(scoreOf(t, i, finalOf(t, i, C.A[t][i]).v));
      out[t] = arr;
    });
    return out;
  }
  function b64bytes(b64) { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }

  async function save() {
    const msg = $('#saveMsg'); msg.className = 'msg';
    if (S.busy) { msg.textContent = '검사지를 읽는 중입니다. 끝난 뒤 저장해 주세요.'; return; }
    const flags = countFlags();
    if (flags && !S.armed) {
      S.armed = true; msg.className = 'msg err';
      msg.textContent = `확인하지 않은 문항이 ${flags}개 있습니다. 위에서 확인하거나, 그대로 저장하려면 '엑셀 파일 저장'을 한 번 더 누르세요.`;
      return;
    }
    S.armed = false;
    if (S.tpl === 'own' && !S.ownFile) { msg.className = 'msg err'; msg.textContent = '넣을 엑셀 파일을 먼저 골라 주세요.'; return; }
    let name = ($('#fname').value || defaultName()).trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/\.xlsx$/i, '');
    if (!name) name = defaultName();
    name += '.xlsx';
    const btn = $('#btnSave'); btn.disabled = true; msg.textContent = '엑셀 파일을 만드는 중…';
    try {
      if (!inClaude && !window.APP_HOOKS && window.claude && typeof window.claude.use === 'function') inClaude = true;
      if (inClaude && !DL) { try { DL = await window.claude.use('downloads'); } catch (e) { DL = null; } }
      const H = window.APP_HOOKS || {};
      const src = S.tpl === 'own' ? await S.ownFile.arrayBuffer() : H.templateBytes ? await H.templateBytes() : b64bytes(TEMPLATE_B64);
      const book = await XL.open(src);
      XL.fill(book, answersForExcel(), { fresh: S.tpl !== 'own' });
      const blob = await XL.build(book, 'blob');
      if (H.deliver) {
        await H.deliver(name, blob, msg);
      } else if (DL) {
        msg.textContent = '저장 확인 창에서 저장을 눌러 주세요.';
        await DL.save({ filename: name, data: blob });
        msg.className = 'msg good'; msg.textContent = `저장했습니다: ${name}`;
      } else if (!inClaude) {
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
        msg.className = 'msg good'; msg.textContent = `다운로드를 시작했습니다: ${name}`;
      } else {
        msg.className = 'msg err'; msg.textContent = '이 화면에서는 파일을 저장할 수 없습니다. 컴퓨터나 휴대폰 브라우저의 claude.ai에서 이 앱을 열어 저장해 주세요.';
      }
    } catch (e) {
      const code = e && e.code;
      msg.className = 'msg err';
      if (code === 'declined') msg.textContent = '저장을 취소했습니다. 필요하면 다시 누르세요.';
      else if (code === 'rate_limited') msg.textContent = '저장 창이 이미 열려 있습니다. 잠시 후 다시 눌러 주세요.';
      else if (code === 'host_unavailable' || code === 'unavailable') msg.textContent = '이 앱 화면에서는 저장할 수 없습니다. 휴대폰 브라우저나 컴퓨터에서 열어 저장해 주세요.';
      else if (e && e.userMsg) msg.textContent = e.userMsg;
      else msg.textContent = '저장하지 못했습니다' + (e && e.message ? ` (${e.message})` : '') + '.';
      if (!(e && (e.userMsg || code))) console.error(e);
    } finally { btn.disabled = false; }
  }

  async function pickOwn(file) {
    const info = $('#ownInfo');
    if (!file) return;
    try {
      const book = await XL.open(await file.arrayBuffer());
      S.ownFile = file; S.ownName = file.name;
      info.textContent = `${file.name} · '${book.sheet.name}' 시트에 넣습니다.` + (book.rowsOk ? '' : ' (B열 문항 번호가 양식과 달라 보입니다. 확인해 주세요.)');
      info.style.color = book.rowsOk ? '' : 'var(--warn)';
    } catch (e) {
      S.ownFile = null; info.style.color = 'var(--bad)';
      info.textContent = /CDI·SAIC·TAIC/.test(e.message) ? e.message : '이 파일을 엑셀로 열지 못했습니다. .xlsx 파일을 골라 주세요.';
    }
    renderPlan();
  }

  // ---------------------------------------------------------------- 이벤트
  function setEdit(test, item, v) { S.edits[test][item] = { v }; S.keep[test + item] = true; S.armed = false; }
  document.addEventListener('click', ev => {
    const t = ev.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act, test = t.dataset.t, item = +t.dataset.i;
    if (act === 'pick') { const j = +t.dataset.j; setEdit(test, item, j < 0 ? null : j); renderAll(); }
    else if (act === 'ok') { const C = collect(), a = C.A[test][item]; setEdit(test, item, a ? a.dec.pick : null); renderAll(); }
    else if (act === 'okall') {
      const C = collect(); for (let i = 1; i <= INFO[test].n; i++) { const a = C.A[test][i], f = finalOf(test, i, a); if (f.st === 'check') setEdit(test, i, a.dec.pick); }
      renderAll();
    }
    else if (act === 'goto') {
      if (S.onlyFlag[test]) { S.keep[test + item] = true; renderAll(); }
      const el = document.getElementById(`it-${test}-${item}`);
      if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1200); }
    }
    else if (act === 'manual') { S.manual[test] = true; S.onlyFlag[test] = false; renderAll(); document.getElementById('test-' + test)?.scrollIntoView({ block: 'start' }); }
    else if (act === 'view') {
      const p = S.pages.find(x => x.id === +t.dataset.id); if (!p || !(p.view || p.thumb)) return;
      $('#viewImg').src = p.view || p.thumb; $('#viewTitle').textContent = p.name; openDlg($('#dlgView'));
    }
    else if (act === 'rot') {
      const p = S.pages.find(x => x.id === +t.dataset.id); if (!p) return;
      p.rotForce = ((p.rotNow || 0) + 90) % 360; p.status = 'wait'; renderPages(); processQueue();
    }
    else if (act === 'del') {
      const i = S.pages.findIndex(x => x.id === +t.dataset.id); if (i < 0) return;
      const p = S.pages[i]; clearEditsFor(p.res && p.res.key); freeRes(p); S.pages.splice(i, 1);
      renderPages(); renderAll();
    }
  });
  document.addEventListener('change', ev => {
    const t = ev.target;
    if (t.dataset.act === 'only') { S.onlyFlag[t.dataset.t] = t.checked; renderAll(); }
    else if (t.dataset.act === 'kind') {
      const p = S.pages.find(x => x.id === +t.dataset.id); if (!p) return;
      p.keyOv = t.value; p.status = 'wait'; renderPages(); processQueue();
    }
    else if (t.name === 'tpl') { S.tpl = t.value; $('#ownBox').hidden = S.tpl !== 'own'; S.armed = false; renderPlan(); }
  });
  $('#btnPick').onclick = () => $('#filePick').click();
  $('#btnCam').onclick = () => $('#fileCam').click();
  $('#filePick').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
  $('#fileCam').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
  $('#btnOwn').onclick = () => $('#fileOwn').click();
  $('#fileOwn').onchange = e => { pickOwn(e.target.files[0]); e.target.value = ''; };
  $('#btnSave').onclick = save;
  $('#btnHelp').onclick = () => openDlg($('#dlgHelp'));
  if (matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0) $('#btnCam').hidden = false;
  document.querySelectorAll('dialog').forEach(d => {
    d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) { if (d.close) d.close(); d.removeAttribute('open'); } });
  });
  $('#btnReset').onclick = () => {
    if (S.busy) { toast('읽는 중입니다. 끝난 뒤 다시 눌러 주세요.'); return; }
    S.pages.forEach(freeRes); S.pages = []; S.edits = { CDI: {}, SAIC: {}, TAIC: {} }; S.keep = {}; S.manual = {}; S.scrolled = false; S.armed = false;
    S.onlyFlag = { CDI: true, SAIC: true, TAIC: true };
    $('#upStatus').textContent = ''; $('#saveMsg').textContent = ''; $('#fname').value = '';
    renderPages(); renderAll();
  };
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach(n => drop.addEventListener(n, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(n => drop.addEventListener(n, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => { e.preventDefault(); if (!drop.contains(e.target)) addFiles(e.dataTransfer.files); });

  // 저장 기능(Claude 안에서 열었을 때)
  inClaude = !window.APP_HOOKS && !!(window.claude && typeof window.claude.use === 'function');
  if (inClaude) {
    window.claude.use('downloads').then(d => { DL = d || null; }).catch(() => { DL = null; });
  }
  if (!window.pdfjsLib) setTimeout(() => { if (!window.pdfjsLib) $('#upStatus').textContent = 'PDF를 읽는 도구를 불러오지 못했습니다. 사진 파일은 쓸 수 있습니다.'; }, 4000);
  window.__APP = { S, collect, summary, answersForExcel, addFiles, renderPlan, toast };
  renderPages(); renderAll();
}
