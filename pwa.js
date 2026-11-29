/* 설치형 앱(PWA) 전용: 오프라인 작동, 설치 안내, 채점 양식 보관(이 기기 안), 파일 저장 방식
 * 검사지·엑셀은 인터넷으로 보내지 않습니다. 이 페이지는 보안 정책(CSP)으로 다른 주소와 통신이 막혀 있습니다.
 */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var BUILD = (document.querySelector('meta[name="app-build"]') || {}).content || '';
  var XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  var IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var STANDALONE = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;

  // PDF 읽기 도구는 앱에 들어 있는 파일을 별도 작업자(worker)로 씀
  if (window.pdfjsLib) window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js';

  // ---------------------------------------------------------------- 기기 저장소(IndexedDB)
  var DB = 'child-form-to-excel', ST = 'kv';
  function kvOpen() {
    return new Promise(function (res, rej) {
      if (!window.indexedDB) { rej(new Error('이 브라우저는 기기 저장소를 쓸 수 없습니다.')); return; }
      var r = indexedDB.open(DB, 1);
      r.onupgradeneeded = function () { r.result.createObjectStore(ST); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error || new Error('기기 저장소를 열지 못했습니다.')); };
    });
  }
  function kv(mode, fn) {
    return kvOpen().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(ST, mode), out, rq = fn(tx.objectStore(ST));
        if (rq) rq.onsuccess = function () { out = rq.result; };
        tx.oncomplete = function () { db.close(); res(out); };
        tx.onerror = tx.onabort = function () { db.close(); rej(tx.error || new Error('기기 저장소 오류')); };
      });
    });
  }

  var saved = null; // { name, bytes: ArrayBuffer, sheet, savedAt }
  var pendingFile = null;

  window.APP_HOOKS = {
    templateBytes: function () {
      if (!saved) {
        var e = new Error('no-template');
        e.userMsg = "먼저 '채점 양식 엑셀 고르기'를 눌러 채점용 엑셀을 골라 주세요. 처음 한 번만 고르면 됩니다.";
        var b = $('#btnTpl'); if (b) b.focus();
        return Promise.reject(e);
      }
      return Promise.resolve(saved.bytes.slice(0));
    },
    deliver: function (name, blob, msg) {
      var file = null;
      try { file = new File([blob], name, { type: XLSX_MIME }); } catch (e) { file = null; }
      if (IS_IOS && file && navigator.canShare && navigator.canShare({ files: [file] })) {
        pendingFile = file;
        $('#shareBox').hidden = false;
        msg.className = 'msg good';
        msg.textContent = "엑셀 파일을 만들었습니다. 아래 '파일에 저장·공유'를 누르고 '파일에 저장'을 고르세요.";
        setTimeout(function () { $('#btnShare').focus(); }, 50);
        return Promise.resolve();
      }
      download(name, blob);
      msg.className = 'msg good';
      msg.textContent = '저장했습니다: ' + name + (IS_IOS ? '' : ' (다운로드 폴더)');
      return Promise.resolve();
    }
  };

  function download(name, blob) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; a.rel = 'noopener';
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 8000);
  }

  function renderSaved(note, bad) {
    var box = $('#savedTpl'); if (!box) return;
    box.textContent = '';
    var line = document.createElement('div'); line.className = 'saved-line';
    if (saved) {
      var t = document.createElement('span');
      t.textContent = '이 기기에 보관 중: ' + saved.name;
      line.appendChild(t);
      line.appendChild(btn('바꾸기', 'btn small', function () { $('#fileTpl').click(); }, 'btnTpl'));
      line.appendChild(btn('지우기', 'btn small', forget));
    } else {
      line.appendChild(btn('채점 양식 엑셀 고르기', 'btn small primary', function () { $('#fileTpl').click(); }, 'btnTpl'));
      var s = document.createElement('span'); s.className = 'hint'; s.textContent = '처음 한 번만 고르면 됩니다.';
      line.appendChild(s);
    }
    box.appendChild(line);
    if (note) { var n = document.createElement('p'); n.className = 'hint'; n.textContent = note; if (bad) n.style.color = 'var(--bad)'; box.appendChild(n); }
  }
  function btn(label, cls, fn, id) {
    var b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = label; b.onclick = fn; if (id) b.id = id; return b;
  }

  function pickTemplate(file) {
    if (!file) return;
    file.arrayBuffer().then(function (buf) {
      return XL.open(buf.slice(0)).then(function (book) {
        var rec = { name: file.name, bytes: buf, sheet: book.sheet.name, savedAt: Date.now() };
        return kv('readwrite', function (st) { return st.put(rec, 'template'); }).then(function () {
          saved = rec;
          renderSaved("보관했습니다. '" + book.sheet.name + "' 시트에 넣습니다." + (book.rowsOk ? '' : ' (B열 문항 번호가 양식과 달라 보입니다. 확인해 주세요.)'));
        }, function () {
          saved = rec; // 저장소를 못 쓰면 이번 실행 동안만 사용
          renderSaved('이 기기에 보관하지 못해 이번에만 씁니다. 앱을 다시 열면 한 번 더 골라 주세요.');
        });
      });
    }).catch(function (e) {
      renderSaved(/CDI·SAIC·TAIC/.test(e.message) ? e.message : '이 파일을 엑셀로 열지 못했습니다. .xlsx 파일을 골라 주세요.', true);
    }).then(function () { if (window.__APP) window.__APP.renderPlan(); });
  }
  function forget() {
    kv('readwrite', function (st) { return st.delete('template'); }).catch(function () {}).then(function () {
      saved = null; renderSaved('보관해 둔 채점 양식을 지웠습니다.');
      if (window.__APP) window.__APP.renderPlan();
    });
  }

  // ---------------------------------------------------------------- 상태 줄 · 설치 안내 · 새 버전
  function status(text) { var el = $('#appStatus'); if (el) el.textContent = text; }
  var offlineReady = false;
  function showReady() {
    offlineReady = true;
    status('인터넷 없이도 작동합니다' + (BUILD ? ' · 버전 ' + BUILD : ''));
  }

  var deferred = null;
  function dismissed() { try { return localStorage.getItem('cfe-install-hide') === '1'; } catch (e) { return false; } }
  function showInstall() {
    if (STANDALONE || dismissed()) return;
    var bar = $('#installBar'); if (!bar) return;
    if (IS_IOS) { // iPhone·iPad는 설치 단추가 없고 Safari 메뉴로만 추가
      $('#installBtn').hidden = true; $('#installHint').textContent = "Safari 아래쪽 공유 단추(□↑) → '홈 화면에 추가'를 누르세요."; bar.hidden = false;
    } else if (deferred) { $('#installBtn').hidden = false; $('#installHint').textContent = '바탕화면·홈 화면에 아이콘을 만들어 앱처럼 씁니다.'; bar.hidden = false; }
  }
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferred = e; showInstall(); });
  window.addEventListener('appinstalled', function () { deferred = null; var b = $('#installBar'); if (b) b.hidden = true; status('앱을 설치했습니다. 이제 아이콘으로 열 수 있습니다.'); });

  function init() {
    renderSaved();
    kv('readonly', function (st) { return st.get('template'); }).then(function (rec) {
      if (rec && rec.bytes) { saved = rec; renderSaved(); if (window.__APP) window.__APP.renderPlan(); }
    }).catch(function () { renderSaved('이 기기의 저장소를 쓸 수 없어 채점 양식을 보관하지 못합니다. 저장할 때마다 엑셀을 골라 주세요.', true); });
    $('#fileTpl').onchange = function (e) { pickTemplate(e.target.files[0]); e.target.value = ''; };
    $('#btnShare').onclick = function () {
      if (!pendingFile) return;
      var f = pendingFile, msg = $('#saveMsg');
      navigator.share({ files: [f], title: f.name }).then(function () {
        $('#shareBox').hidden = true; msg.className = 'msg good'; msg.textContent = '보냈습니다: ' + f.name;
      }).catch(function (e) {
        if (e && e.name === 'AbortError') { msg.className = 'msg'; msg.textContent = "취소했습니다. '파일에 저장·공유'를 다시 누를 수 있습니다."; }
        else { download(f.name, f); msg.className = 'msg good'; msg.textContent = '다운로드로 저장했습니다: ' + f.name; }
      });
    };
    $('#installBtn').onclick = function () {
      if (!deferred) return;
      deferred.prompt();
      deferred.userChoice.then(function (r) { deferred = null; $('#installBtn').hidden = true; if (r && r.outcome === 'accepted') $('#installBar').hidden = true; });
    };
    $('#installClose').onclick = function () { $('#installBar').hidden = true; try { localStorage.setItem('cfe-install-hide', '1'); } catch (e) { /* 무시 */ } };
    if (IS_IOS && !STANDALONE) showInstall();

    if (!('serviceWorker' in navigator) || location.protocol === 'file:') { status(BUILD ? '버전 ' + BUILD : ''); return; }
    var had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
      if (reg.update) reg.update().catch(function () { /* 인터넷이 없으면 다음에 */ });
    }).catch(function () { status('인터넷이 연결되어 있을 때만 작동합니다' + (BUILD ? ' · 버전 ' + BUILD : '')); });
    navigator.serviceWorker.ready.then(showReady);
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!had) { had = true; return; }
      var busy = window.__APP && window.__APP.S && window.__APP.S.pages.length;
      if (!busy) location.reload();
      else status('새 버전이 준비되었습니다. 지금 작업을 마친 뒤 앱을 다시 열면 바뀝니다.');
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else setTimeout(init, 0);
})();
