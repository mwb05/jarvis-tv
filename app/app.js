/* Jarvis TV home screen. Runs in the TV's browser engine (Chrome 56 on a 2018 Samsung): ES5 only.
 * Data comes from the TV keeper on 127.0.0.1:8097 (it talks to Jarvis over the internet). If the
 * keeper is not answering, the app tiles still work: they fall back to the TV's own app launcher. */
(function () {
  if (window.__jarvisTvApp) return;
  window.__jarvisTvApp = true;

  var KEEPER = window.JARVIS_TV_KEEPER || 'http://127.0.0.1:8097';
  var TV_API = window.JARVIS_TV_API || 'http://127.0.0.1:8001';
  var APP_VERSION = '1.0.0';

  var DEFAULT_APPS = [
    { key: 'netflix', name: 'Netflix', ids: ['3201907018807', '11101200001'], color: '#e50914' },
    { key: 'youtube', name: 'YouTube', ids: ['111299001912'], color: '#ff0000' },
    { key: 'prime', name: 'Prime Video', ids: ['3201910019365', 'org.tizen.ignition'], color: '#00a8e1' },
    { key: 'disney', name: 'Disney+', ids: ['3201901017640'], color: '#113ccf' },
    { key: 'hulu', name: 'Hulu', ids: ['3201601007625'], color: '#1ce783' }
  ];
  var EXTRA = [
    { key: 'source', name: 'TV & Inputs', action: 'source' },
    { key: 'samsung', name: 'Samsung Home', action: 'samsung' },
    { key: 'refresh', name: 'Refresh', action: 'refresh' }
  ];

  var state = { apps: DEFAULT_APPS, installed: {}, paired: null, code: null, tiles: null, keeper: null, reloadAt: 0 };
  var focus = { row: 0, col: 0 };
  var rows = [[], []];
  var overlayOn = false, lastOverlayAt = 0, firstReloadAt = null;

  // ---- helpers ---------------------------------------------------------------------------------
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function xhr(method, url, timeout, cb) {
    var x = new XMLHttpRequest();
    var done = false;
    function fin(err, status, text) { if (done) return; done = true; if (cb) cb(err, status, text); }
    try { x.open(method, url, true); } catch (e) { return fin(e); }
    x.timeout = timeout || 5000;
    x.onload = function () { fin(null, x.status, x.responseText); };
    x.onerror = function () { fin(new Error('network')); };
    x.ontimeout = function () { fin(new Error('timeout')); };
    try { x.send(); } catch (e) { fin(e); }
  }
  function getJson(url, timeout, cb) {
    xhr('GET', url, timeout, function (err, status, text) {
      if (err || status !== 200) return cb(err || new Error('HTTP ' + status));
      var j; try { j = JSON.parse(text); } catch (e) { return cb(e); }
      cb(null, j);
    });
  }
  var msgTimer = null;
  function say(text) {
    var m = $('jt-msg'); if (!m) return;
    m.textContent = text; m.className = 'jt-msg on';
    clearTimeout(msgTimer);
    msgTimer = setTimeout(function () { m.className = 'jt-msg'; }, 4000);
  }

  // ---- building the screen ---------------------------------------------------------------------
  function build() {
    var boot = $('boot'); if (boot) boot.parentNode.removeChild(boot);
    var root = el('div'); root.id = 'jt';
    var top = el('div', 'jt-top');
    var left = el('div');
    var clock = el('div', 'jt-clock'); clock.id = 'jt-clock';
    var date = el('div', 'jt-date'); date.id = 'jt-date';
    left.appendChild(clock); left.appendChild(date);
    var right = el('div', 'jt-weather');
    var temp = el('div', 'jt-temp'); temp.id = 'jt-temp';
    var wtext = el('div', 'jt-wtext'); wtext.id = 'jt-wtext';
    right.appendChild(temp); right.appendChild(wtext);
    top.appendChild(left); top.appendChild(right);
    root.appendChild(top);

    var pair = el('div', 'jt-pair'); pair.id = 'jt-pair';
    root.appendChild(pair);

    root.appendChild(el('div', 'jt-row-title', 'Watch'));
    var r0 = el('div', 'jt-row'); r0.id = 'jt-row0'; root.appendChild(r0);
    root.appendChild(el('div', 'jt-row-title', 'TV'));
    var r1 = el('div', 'jt-row'); r1.id = 'jt-row1'; r1.style.height = '236px'; root.appendChild(r1);
    root.appendChild(el('div', 'jt-row-title', 'Jarvis'));
    var cards = el('div', 'jt-cards'); cards.id = 'jt-cards'; root.appendChild(cards);

    var status = el('div', 'jt-status'); status.id = 'jt-status'; root.appendChild(status);
    var msg = el('div', 'jt-msg'); msg.id = 'jt-msg'; root.appendChild(msg);
    var ov = el('div', 'jt-overlay'); ov.id = 'jt-overlay'; root.appendChild(ov);
    document.body.appendChild(root);
  }

  function renderTiles() {
    var r0 = $('jt-row0'), r1 = $('jt-row1');
    r0.innerHTML = ''; r1.innerHTML = '';
    rows = [[], []];
    var list = state.apps || DEFAULT_APPS;
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      if (a.key === 'browser') continue;
      var allGone = a.ids && a.ids.length && a.ids.every(function (id) { return state.installed[id] === false; });
      if (allGone) continue; // the TV says it is not installed
      var t = el('div', 'jt-tile', a.name);
      t.style.background = a.color || '#2a3448';
      r0.appendChild(t);
      rows[0].push({ node: t, app: a });
    }
    for (var k = 0; k < EXTRA.length; k++) {
      var tt = el('div', 'jt-tile small', EXTRA[k].name);
      r1.appendChild(tt);
      rows[1].push({ node: tt, extra: EXTRA[k] });
    }
    if (focus.col >= rows[focus.row].length) focus.col = Math.max(0, rows[focus.row].length - 1);
    paintFocus();
  }

  function paintFocus() {
    for (var r = 0; r < rows.length; r++) for (var c = 0; c < rows[r].length; c++) {
      rows[r][c].node.className = rows[r][c].node.className.replace(/ ?focus/g, '') + ((r === focus.row && c === focus.col) ? ' focus' : '');
    }
  }

  function renderInfo() {
    var tl = state.tiles || {};
    var w = tl.weather;
    $('jt-temp').textContent = w ? (w.temp + '\u00b0') : '';
    $('jt-wtext').textContent = w ? (w.text + '  \u2022  ' + w.high + '\u00b0 / ' + w.low + '\u00b0' + (w.label ? '  \u2022  ' + w.label : '')) : '';
    var pair = $('jt-pair');
    if (state.paired === false && state.code) {
      pair.innerHTML = '';
      pair.appendChild(document.createTextNode('Link this TV: text or tell Jarvis'));
      pair.appendChild(el('b', null, 'TV code ' + state.code));
      pair.className = 'jt-pair on';
    } else pair.className = 'jt-pair';
    var cards = $('jt-cards'); cards.innerHTML = '';
    var list = (tl.cards || []);
    if (!list.length) {
      var c0 = el('div', 'jt-card');
      c0.appendChild(el('h3', null, 'Jarvis'));
      c0.appendChild(el('p', null, state.keeper ? (state.paired ? 'Say "Hey Jarvis, put ... on the TV".' : 'Waiting to be linked.') : 'Keeper not running: app tiles still work.'));
      cards.appendChild(c0);
    }
    for (var i = 0; i < list.length && i < 6; i++) {
      var c = el('div', 'jt-card');
      c.appendChild(el('h3', null, list[i].title || ''));
      c.appendChild(el('p', null, list[i].body || ''));
      cards.appendChild(c);
    }
    $('jt-status').textContent = 'Jarvis TV ' + APP_VERSION + (state.keeper ? '  \u2022  keeper ' + state.keeper : '  \u2022  keeper offline');
  }

  function tick() {
    var d = new Date();
    var h = d.getHours(), m = d.getMinutes();
    var ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12; if (h === 0) h = 12;
    $('jt-clock').textContent = h + ':' + (m < 10 ? '0' : '') + m + ' ' + ap;
    var days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    var months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    $('jt-date').textContent = days[d.getDay()] + ', ' + months[d.getMonth()] + ' ' + d.getDate();
  }

  // ---- overlay (cameras, a page, a message from Jarvis) ----------------------------------------
  function showOverlay(o) {
    var ov = $('jt-overlay'); ov.innerHTML = '';
    if (o.kind === 'image' || /\.(jpg|jpeg|png|gif)(\?|$)/i.test(o.url || '')) {
      var img = el('img'); img.src = o.url; ov.appendChild(img);
    } else if (o.url) {
      var f = el('iframe'); f.src = o.url; ov.appendChild(f);
    } else {
      ov.appendChild(el('div', 'jt-otext', (o.title ? o.title + '\n\n' : '') + (o.text || '')));
    }
    ov.appendChild(el('div', 'jt-ohint', 'Back to close'));
    ov.className = 'jt-overlay on';
    overlayOn = true;
    if (o.kind === 'toast') setTimeout(closeOverlay, 12000);
  }
  function closeOverlay() {
    if (!overlayOn) return;
    var ov = $('jt-overlay'); ov.className = 'jt-overlay'; ov.innerHTML = '';
    overlayOn = false;
    xhr('GET', KEEPER + '/overlay-done', 2000);
  }

  // ---- actions ---------------------------------------------------------------------------------
  function launchDirect(app, i) {
    i = i || 0;
    if (!app.ids || i >= app.ids.length) { say(app.name + ' did not open'); return; }
    var id = app.ids[i];
    if (window.tizen && tizen.application && tizen.application.launch) {
      try {
        tizen.application.launch(id, function () {}, function () { launchDirect(app, i + 1); });
        return;
      } catch (e) {}
    }
    xhr('POST', TV_API + '/api/v2/applications/' + id, 5000, function (err, status) {
      if (err || status >= 300) launchDirect(app, i + 1);
    });
  }
  function openApp(app) {
    say('Opening ' + app.name + '...');
    xhr('GET', KEEPER + '/launch?app=' + encodeURIComponent(app.key), 8000, function (err, status) {
      if (!err && status === 200) return;
      launchDirect(app);
    });
  }
  function doExtra(x) {
    if (x.action === 'source') { xhr('GET', KEEPER + '/key?key=KEY_SOURCE', 3000, function (err) { if (err) say('Use the Source button on the remote'); }); }
    else if (x.action === 'samsung') { say('Press Home again within a minute to stay on Samsung\'s bar'); xhr('GET', KEEPER + '/key?key=KEY_HOME', 3000); }
    else if (x.action === 'refresh') { location.reload(); }
  }
  function activate() {
    var t = rows[focus.row][focus.col];
    if (!t) return;
    if (t.app) openApp(t.app); else if (t.extra) doExtra(t.extra);
  }

  function onKey(e) {
    var k = e.keyCode;
    if (overlayOn) {
      if (k === 10009 || k === 8 || k === 27 || k === 13) { closeOverlay(); e.preventDefault(); }
      return;
    }
    if (k === 37) { if (focus.col > 0) focus.col--; }
    else if (k === 39) { if (focus.col < rows[focus.row].length - 1) focus.col++; }
    else if (k === 38) { if (focus.row > 0) { focus.row--; focus.col = Math.min(focus.col, rows[focus.row].length - 1); } }
    else if (k === 40) { if (focus.row < rows.length - 1) { focus.row++; focus.col = Math.min(focus.col, rows[focus.row].length - 1); } }
    else if (k === 13) { activate(); }
    else if (k === 10009) { e.preventDefault(); return; } // Back on our home screen: stay here
    else return;
    e.preventDefault();
    paintFocus();
  }

  // ---- keeper polling --------------------------------------------------------------------------
  function poll() {
    getJson(KEEPER + '/state', 4000, function (err, j) {
      if (err) {
        if (state.keeper !== null) { state.keeper = null; renderInfo(); }
        return;
      }
      var appsChanged = JSON.stringify(j.apps || null) !== JSON.stringify(state.apps) || JSON.stringify(j.installed || {}) !== JSON.stringify(state.installed);
      state.keeper = j.keeper; state.paired = j.paired; state.code = j.code; state.tiles = j.tiles;
      if (j.apps && j.apps.length) state.apps = j.apps;
      state.installed = j.installed || {};
      if (appsChanged) renderTiles();
      renderInfo();
      if (firstReloadAt === null) firstReloadAt = j.reloadAt || 0;
      else if (j.reloadAt && j.reloadAt !== firstReloadAt) { location.reload(); return; }
      if (j.overlay && j.overlay.at && j.overlay.at !== lastOverlayAt) { lastOverlayAt = j.overlay.at; showOverlay(j.overlay); }
    });
  }

  function registerKeys() {
    try {
      if (window.tizen && tizen.tvinputdevice) {
        ['ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue'].forEach(function (k) { try { tizen.tvinputdevice.registerKey(k); } catch (e) {} });
      }
    } catch (e) {}
  }

  function start() {
    build();
    renderTiles();
    renderInfo();
    tick();
    setInterval(tick, 10000);
    registerKeys();
    document.addEventListener('keydown', onKey);
    poll();
    setInterval(poll, 4000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
