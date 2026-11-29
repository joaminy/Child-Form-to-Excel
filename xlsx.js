/* 채점 엑셀에 응답 넣기 — 엑셀 파일(zip) 안의 시트 XML에서 필요한 칸만 바꿔
 * 서식·수식·병합·인쇄 설정을 그대로 둔다. 기기 안에서만 동작. (JSZip 필요)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.XL = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var COLS = { CDI: 'C', SAIC: 'D', TAIC: 'E' };
  var NITEMS = { CDI: 27, SAIC: 20, TAIC: 20 };
  var CUT = { CDI: [28, 25, 21], SAIC: [46, 42, 38], TAIC: [48, 44, 40] }; // 고도 > a, 중등도 > b, 경도 > c
  var FORMULAS = {
    C30: 'SUM(C3:C29)', D30: 'SUM(D3:D22)', E30: 'SUM(E3:E22)',
    C31: 'IF(C30>28,"고도",IF(C30>25,"중등도",IF(C30>21,"경도",IF(C30<22,"문제없음"))))',
    D31: 'IF(D30>46,"고도",IF(D30>42,"중등도",IF(D30>38,"경도",IF(D30<39,"문제없음"))))',
    E31: 'IF(E30>48,"고도",IF(E30>44,"중등도",IF(E30>40,"경도",IF(E30<41,"문제없음"))))'
  };

  function severity(test, total) { var c = CUT[test]; return total > c[0] ? '고도' : total > c[1] ? '중등도' : total > c[2] ? '경도' : '문제없음'; }

  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function unesc(s) { return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'); }
  function colNum(ref) { var m = /^([A-Z]+)/.exec(ref)[1], n = 0; for (var i = 0; i < m.length; i++) n = n * 26 + m.charCodeAt(i) - 64; return n; }
  function rowNum(ref) { return +/(\d+)$/.exec(ref)[1]; }

  function findCell(xml, ref) {
    var re = new RegExp('<c r="' + ref + '"(\\s[^>]*?)?(/>|>([\\s\\S]*?)</c>)');
    var m = re.exec(xml);
    if (!m) return null;
    return { index: m.index, len: m[0].length, attrs: m[1] || '', inner: m[2] === '/>' ? '' : (m[3] || '') };
  }

  // 칸 값 바꾸기(숫자 또는 비움). 칸이 없으면 줄 안의 알맞은 자리에 새로 넣는다
  function setNum(xml, ref, val) {
    var c = findCell(xml, ref), attrs, neu;
    if (c) {
      attrs = c.attrs.replace(/\s+t="[^"]*"/, '');
      neu = val == null ? '<c r="' + ref + '"' + attrs + '/>' : '<c r="' + ref + '"' + attrs + '><v>' + val + '</v></c>';
      return xml.slice(0, c.index) + neu + xml.slice(c.index + c.len);
    }
    if (val == null) return xml;
    neu = '<c r="' + ref + '"><v>' + val + '</v></c>';
    var r = rowNum(ref), cn = colNum(ref);
    var rm = new RegExp('<row r="' + r + '"([^>]*?)(/>|>([\\s\\S]*?)</row>)').exec(xml);
    if (!rm) { // 줄이 없으면 순서에 맞게 새 줄
      var rows = /<sheetData\s*\/>/.test(xml) ? null : xml.match(/<row r="(\d+)"/g) || [];
      var rowXml = '<row r="' + r + '">' + neu + '</row>';
      if (rows === null) return xml.replace(/<sheetData\s*\/>/, '<sheetData>' + rowXml + '</sheetData>');
      var after = null;
      for (var i = 0; i < rows.length; i++) { var rn = +/\d+/.exec(rows[i])[0]; if (rn > r) { after = rows[i]; break; } }
      if (after) { var pos = xml.indexOf(after); return xml.slice(0, pos) + rowXml + xml.slice(pos); }
      return xml.replace('</sheetData>', rowXml + '</sheetData>');
    }
    var inner = rm[2] === '/>' ? '' : rm[3], cells = inner.match(/<c r="[A-Z]+\d+"/g) || [], ins = inner.length;
    for (var k = 0; k < cells.length; k++) { var ref2 = /r="([A-Z]+\d+)"/.exec(cells[k])[1]; if (colNum(ref2) > cn) { ins = inner.indexOf(cells[k]); break; } }
    var newInner = inner.slice(0, ins) + neu + inner.slice(ins);
    var newRow = '<row r="' + r + '"' + rm[1] + '>' + newInner + '</row>';
    return xml.slice(0, rm.index) + newRow + xml.slice(rm.index + rm[0].length);
  }

  function getText(xml, ref, sst) {
    var c = findCell(xml, ref); if (!c) return null;
    var v = /<v>([\s\S]*?)<\/v>/.exec(c.inner), t = /\st="([^"]*)"/.exec(c.attrs);
    if (t && t[1] === 's' && v) return sst[+v[1]] || '';
    if (t && t[1] === 'inlineStr') { var is = c.inner.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []; return unesc(is.map(function (x) { return x.replace(/<[^>]+>/g, ''); }).join('')); }
    return v ? unesc(v[1]) : null;
  }
  function getNum(xml, ref) {
    var c = findCell(xml, ref); if (!c) return null;
    if (/\st="(s|str|inlineStr|b|e)"/.test(c.attrs)) return null;
    var v = /<v>([\s\S]*?)<\/v>/.exec(c.inner);
    return v && v[1] !== '' && isFinite(+v[1]) ? +v[1] : null;
  }
  function getFormula(xml, ref) { var c = findCell(xml, ref); if (!c) return null; var f = /<f[^>]*>([\s\S]*?)<\/f>/.exec(c.inner); return f ? unesc(f[1]) : null; }

  // 수식 칸의 저장된 결과값(캐시) 바꾸기. value === undefined 이면 캐시를 지워 엑셀이 다시 계산하게 함
  function setCached(xml, ref, value) {
    var c = findCell(xml, ref);
    if (!c || !/<f[\s>]/.test(c.inner)) return xml;
    var inner = c.inner.replace(/<v>[\s\S]*?<\/v>|<v\/>/g, ''), attrs = c.attrs.replace(/\s+t="[^"]*"/, '');
    if (typeof value === 'string') { attrs += ' t="str"'; inner += '<v>' + esc(value) + '</v>'; }
    else if (typeof value === 'number') inner += '<v>' + value + '</v>';
    var neu = '<c r="' + ref + '"' + attrs + '>' + inner + '</c>';
    return xml.slice(0, c.index) + neu + xml.slice(c.index + c.len);
  }

  function parseSST(xml) {
    if (!xml) return [];
    return (xml.match(/<si>[\s\S]*?<\/si>/g) || []).map(function (si) {
      return unesc((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map(function (t) { return t.replace(/<[^>]+>/g, ''); }).join(''));
    });
  }

  // 엑셀 열기 → CDI·SAIC·TAIC 채점 시트 찾기
  function open(data) {
    return JSZip.loadAsync(data).then(function (zip) {
      var wbF = zip.file('xl/workbook.xml'), relF = zip.file('xl/_rels/workbook.xml.rels');
      if (!wbF || !relF) throw new Error('엑셀(.xlsx) 파일이 아닙니다.');
      var sstF = zip.file('xl/sharedStrings.xml');
      return Promise.all([wbF.async('string'), relF.async('string'), sstF ? sstF.async('string') : '']).then(function (r) {
        var wb = r[0], rels = r[1], sst = parseSST(r[2]);
        var sheets = (wb.match(/<sheet\s[^>]*>/g) || []).map(function (tag) {
          var name = /name="([^"]*)"/.exec(tag), rid = /r:id="([^"]*)"/.exec(tag) || /\sid="([^"]*)"/.exec(tag);
          var rel = rid && new RegExp('<Relationship[^>]*Id="' + rid[1] + '"[^>]*>').exec(rels);
          var target = rel && /Target="([^"]*)"/.exec(rel[0]);
          var path = target ? (target[1].charAt(0) === '/' ? target[1].slice(1) : 'xl/' + target[1].replace(/^\.\//, '')) : null;
          return { name: name ? unesc(name[1]) : '', path: path };
        }).filter(function (s) { return s.path && zip.file(s.path); });
        return Promise.all(sheets.map(function (s) { return zip.file(s.path).async('string'); })).then(function (xmls) {
          for (var i = 0; i < sheets.length; i++) {
            var x = xmls[i], c2 = getText(x, 'C2', sst) || '', d2 = getText(x, 'D2', sst) || '', e2 = getText(x, 'E2', sst) || '';
            if (/CDI/i.test(c2) && /SAIC/i.test(d2) && /TAIC/i.test(e2)) {
              var okRows = true;
              for (var k = 1; k <= 27 && okRows; k++) if (getNum(x, 'B' + (k + 2)) !== k) okRows = false;
              return { zip: zip, wb: wb, sheet: sheets[i], xml: x, sst: sst, rowsOk: okRows };
            }
          }
          throw new Error('CDI·SAIC·TAIC 채점 시트를 찾지 못했습니다. 보내 주신 채점 양식과 같은 모양의 엑셀을 골라 주세요.');
        });
      });
    });
  }

  // answers: { CDI: [27개 점수 또는 null], SAIC: [...20], TAIC: [...20] } — 없는 검사는 건드리지 않음
  // opts.fresh: 새 수검자용 — 이번에 없는 검사 칸과 해당 없음 칸(D23·E23)에 남은 예전 값도 비운다
  function fill(book, answers, opts) {
    var x = book.xml, fresh = opts && opts.fresh;
    Object.keys(COLS).forEach(function (test) {
      var arr = answers[test] || (fresh ? new Array(NITEMS[test]).fill(null) : null);
      if (!arr) return;
      for (var i = 0; i < NITEMS[test]; i++) x = setNum(x, COLS[test] + (i + 3), arr[i] == null ? null : arr[i]);
    });
    if (fresh) ['D23', 'E23'].forEach(function (ref) { if (getNum(x, ref) != null) x = setNum(x, ref, null); });
    // 합계·심각도 결과값 새로 기록(수식이 원래 것과 같을 때만, 아니면 지워서 엑셀이 계산)
    var totals = {};
    Object.keys(COLS).forEach(function (test) {
      var col = COLS[test], sum = 0;
      for (var i = 0; i < NITEMS[test]; i++) { var v = getNum(x, col + (i + 3)); if (v != null) sum += v; }
      totals[test] = sum;
      var fT = getFormula(x, col + '30'), fS = getFormula(x, col + '31');
      x = setCached(x, col + '30', fT === FORMULAS[col + '30'] ? sum : undefined);
      x = setCached(x, col + '31', fS === FORMULAS[col + '31'] && fT === FORMULAS[col + '30'] ? severity(test, sum) : undefined);
    });
    var wb = book.wb;
    if (/<calcPr\b/.test(wb)) { if (!/fullCalcOnLoad=/.test(wb)) wb = wb.replace(/<calcPr\b/, '<calcPr fullCalcOnLoad="1"'); }
    else wb = wb.replace(/<\/workbook>/, '<calcPr fullCalcOnLoad="1"/></workbook>');
    book.zip.file(book.sheet.path, x);
    book.zip.file('xl/workbook.xml', wb);
    return { totals: totals, xml: x };
  }

  function build(book, type) {
    return book.zip.generateAsync({ type: type || 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 },
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  return { COLS: COLS, NITEMS: NITEMS, CUT: CUT, FORMULAS: FORMULAS, severity: severity, open: open, fill: fill, build: build,
    setNum: setNum, setCached: setCached, getNum: getNum, getText: getText, getFormula: getFormula, findCell: findCell };
});
