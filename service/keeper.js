/* Jarvis TV keeper - a TizenBrew service that runs ON Matt's Samsung TV.
 *
 * TizenBrew loads this file from jsDelivr and runs it with vm.runInContext() inside its own
 * service, which on a 2018 Samsung (Tizen 4) is Node v4.4.3. So: ES5 only. No let/const, no
 * arrow functions, no Buffer.from, no includes(), no async. `require` and `tizen` are handed in.
 *
 * What it does, with no computer at the house:
 *  - keeps a line open to the Jarvis TV relay on the VPS (pairing code, commands, heartbeat);
 *  - opens apps when our home screen (or Jarvis) asks;
 *  - watches what is on screen through the TV's own local API (127.0.0.1:8001) and, when an app is
 *    closed or Home is pressed, brings our home screen back (once - press Home twice to stay on
 *    Samsung's bar);
 *  - serves our home screen its data and the latest screen code on 127.0.0.1:8097, so a Jarvis
 *    update reaches the TV without anyone touching it.
 *
 * It updates itself too: at start it fetches the relay's copy of this file and, if that copy has a
 * newer KEEPER_VERSION, runs that instead.
 */
var KEEPER_VERSION = '1.0.0';

(function (g) { // g: the vm context's global (TizenBrew copies the real globals into it)
  if (g.__jarvisTvKeeperStarted && !g.__jarvisTvNested) return;
  g.__jarvisTvKeeperStarted = true;

  var http = require('http');
  var https = require('https');
  var net = require('net');
  var fs = require('fs');
  var crypto = require('crypto');
  var urlMod = require('url');

  var RELAY = g.JARVIS_TV_RELAY || 'https://tv.45-80-153-33.sslip.io';
  var TV_HOST = g.JARVIS_TV_TV_HOST || '127.0.0.1';
  var TV_PORT = g.JARVIS_TV_TV_PORT || 8001;
  var LOCAL_PORT = g.JARVIS_TV_LOCAL_PORT || 8097;
  var STATE_FILE = g.JARVIS_TV_STATE_FILE || '/home/owner/share/jarvisTv.json';
  var WATCH_MS = g.JARVIS_TV_WATCH_MS || 2000;
  var HB_MS = g.JARVIS_TV_HB_MS || 60000;
  var GONE_CHECKS = 2;              // "nothing of ours or a known app on screen" this many checks in a row
  var REARM_MS = g.JARVIS_TV_REARM_MS || 60000; // a second Home within this long leaves Samsung's bar alone

  // Let's Encrypt roots. Node 4.4.3's own list predates them, so the relay's certificate would
  // not verify without these. The connection is still fully verified - against these two only.
  var CA_PEM = [
    "-----BEGIN CERTIFICATE-----" + '\n' +
    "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" + '\n' +
    "-----END CERTIFICATE-----",
    "-----BEGIN CERTIFICATE-----" + '\n' +
    "MIICGzCCAaGgAwIBAgIQQdKd0XLq7qeAwSxs6S+HUjAKBggqhkjOPQQDAzBPMQsw" + '\n' +
    "CQYDVQQGEwJVUzEpMCcGA1UEChMgSW50ZXJuZXQgU2VjdXJpdHkgUmVzZWFyY2gg" + '\n' +
    "R3JvdXAxFTATBgNVBAMTDElTUkcgUm9vdCBYMjAeFw0yMDA5MDQwMDAwMDBaFw00" + '\n' +
    "MDA5MTcxNjAwMDBaME8xCzAJBgNVBAYTAlVTMSkwJwYDVQQKEyBJbnRlcm5ldCBT" + '\n' +
    "ZWN1cml0eSBSZXNlYXJjaCBHcm91cDEVMBMGA1UEAxMMSVNSRyBSb290IFgyMHYw" + '\n' +
    "EAYHKoZIzj0CAQYFK4EEACIDYgAEzZvVn4CDCuwJSvMWSj5cz3es3mcFDR0HttwW" + '\n' +
    "+1qLFNvicWDEukWVEYmO6gbf9yoWHKS5xcUy4APgHoIYOIvXRdgKam7mAHf7AlF9" + '\n' +
    "ItgKbppbd9/w+kHsOdx1ymgHDB/qo0IwQDAOBgNVHQ8BAf8EBAMCAQYwDwYDVR0T" + '\n' +
    "AQH/BAUwAwEB/zAdBgNVHQ4EFgQUfEKWrt5LSDv6kviejM9ti6lyN5UwCgYIKoZI" + '\n' +
    "zj0EAwMDaAAwZQIwe3lORlCEwkSHRhtFcP9Ymd70/aTSVaYgLXTWNLxBo1BfASdW" + '\n' +
    "tL4ndQavEi51mI38AjEAi/V3bNTIZargCyzuFJ0nN6T5U6VR5CmD1/iQMVtCnwr1" + '\n' +
    "/q4AaOeMSQ+2b1tbFfLn" + '\n' +
    "-----END CERTIFICATE-----"
  ];

  var started = Date.now();
  var events = [];
  var errors = [];
  function note(kind, detail) {
    var e = { t: new Date().toISOString(), kind: kind };
    if (detail !== undefined) e.detail = detail;
    events.push(e);
    if (events.length > 40) events.shift();
    try { console.log('[jarvis-tv] ' + kind + (detail !== undefined ? ' ' + JSON.stringify(detail) : '')); } catch (x) {}
  }
  function noteErr(where, err) {
    var msg = where + ': ' + (err && err.message ? err.message : String(err));
    errors.push(msg);
    if (errors.length > 10) errors.shift();
    try { console.log('[jarvis-tv] ERR ' + msg); } catch (x) {}
  }

  // ---------------------------------------------------------------------------------------------
  // identity, saved on the TV
  function loadIdentity() {
    try {
      var j = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (j && j.id && j.secret) return j;
    } catch (e) {}
    var ident = { id: 'tv-' + crypto.randomBytes(9).toString('hex'), secret: crypto.randomBytes(24).toString('hex') };
    try { fs.writeFileSync(STATE_FILE, JSON.stringify(ident)); } catch (e) { noteErr('save identity', e); }
    return ident;
  }
  var ident = loadIdentity();

  // ---------------------------------------------------------------------------------------------
  // tiny HTTP client: request(method, fullUrl, bodyObj|null, timeoutMs, cb(err, status, text))
  function request(method, fullUrl, body, timeoutMs, cb) {
    var done = false;
    function finish(err, status, text) { if (done) return; done = true; cb(err, status, text); }
    var u = urlMod.parse(fullUrl);
    var isHttps = u.protocol === 'https:';
    var payload = body ? JSON.stringify(body) : null;
    var opts = {
      method: method, hostname: u.hostname, port: u.port || (isHttps ? 443 : 80), path: u.path,
      headers: { 'Accept': 'application/json' }
    };
    if (payload) {
      opts.headers['Content-Type'] = 'application/json';
      opts.headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (isHttps) { opts.ca = CA_PEM; opts.servername = u.hostname; }
    var req;
    try {
      req = (isHttps ? https : http).request(opts, function (res) {
        var chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () { finish(null, res.statusCode, Buffer.concat(chunks).toString('utf8')); });
        res.on('error', function (e) { finish(e); });
      });
    } catch (e) { return finish(e); }
    req.on('error', function (e) { finish(e); });
    req.setTimeout(timeoutMs || 10000, function () { try { req.abort(); } catch (x) {} finish(new Error('timeout')); });
    if (payload) req.write(payload);
    req.end();
  }
  function requestJson(method, fullUrl, body, timeoutMs, cb) {
    request(method, fullUrl, body, timeoutMs, function (err, status, text) {
      if (err) return cb(err);
      var j = null;
      try { j = JSON.parse(text); } catch (e) {}
      cb(null, status, j, text);
    });
  }

  // ---------------------------------------------------------------------------------------------
  // self-update: run the relay's newer copy instead of this one
  function newer(a, b) {
    var pa = String(a).split('.'), pb = String(b).split('.');
    for (var i = 0; i < 3; i++) {
      var x = parseInt(pa[i] || '0', 10), y = parseInt(pb[i] || '0', 10);
      if (x !== y) return x > y;
    }
    return false;
  }
  function trySelfUpdate(cb) {
    if (g.__jarvisTvNested || g.JARVIS_TV_NO_UPDATE) return cb(false);
    request('GET', RELAY + '/tv/keeper.js', null, 8000, function (err, status, text) {
      if (err || status !== 200 || !text) return cb(false);
      var m = text.match(/var KEEPER_VERSION = '([0-9.]+)'/);
      if (!m || !newer(m[1], KEEPER_VERSION)) return cb(false);
      try {
        g.__jarvisTvNested = true;
        var fn = new Function('require', 'tizen', 'module', text); // eslint-disable-line no-new-func
        fn.call(g, require, g.tizen, { exports: {} }); // `this` in that copy is our context's global
        note('self-update', { from: KEEPER_VERSION, to: m[1] });
        cb(true);
      } catch (e) {
        g.__jarvisTvNested = false;
        noteErr('self-update', e);
        cb(false);
      }
    });
  }

  // ---------------------------------------------------------------------------------------------
  // the TV: launch apps, see what is on screen, press remote keys
  var tz = g.tizen;
  var tbAppId = null;
  try { tbAppId = tz.application.getAppInfo().packageId + '.TizenBrewStandalone'; } catch (e) { tbAppId = g.JARVIS_TV_TB_APP_ID || 'xvvl3S1bvH.TizenBrewStandalone'; }
  var MODULE_NAME = g.JARVIS_TV_MODULE || 'gh/mwb05/jarvis-tv';

  var apps = [ // replaced by the relay's list once it answers
    { key: 'netflix', name: 'Netflix', ids: ['3201907018807', '11101200001'] },
    { key: 'youtube', name: 'YouTube', ids: ['111299001912'] },
    { key: 'prime', name: 'Prime Video', ids: ['3201910019365', 'org.tizen.ignition'] },
    { key: 'disney', name: 'Disney+', ids: ['3201901017640'] },
    { key: 'hulu', name: 'Hulu', ids: ['3201601007625'] }
  ];
  var installed = {}; // appId -> true/false (false = the TV said 404)

  function tvUrl(p) { return 'http://' + TV_HOST + ':' + TV_PORT + p; }

  function findApp(name) {
    var n = String(name || '').toLowerCase().replace(/[^a-z0-9+]/g, '');
    for (var i = 0; i < apps.length; i++) {
      var a = apps[i];
      if (a.key === n || String(a.name).toLowerCase().replace(/[^a-z0-9+]/g, '') === n) return a;
      for (var j = 0; j < a.ids.length; j++) if (a.ids[j] === name) return a;
    }
    if (/^[0-9a-zA-Z._]{6,}$/.test(String(name || ''))) return { key: String(name), name: String(name), ids: [String(name)] };
    return null;
  }

  function launchId(appId, cb) {
    var ok = false;
    if (tz && tz.application && tz.application.launch) {
      try {
        tz.application.launch(appId, function () { ok = true; cb(null, 'tizen'); }, function (e) {
          restLaunch(appId, cb);
        });
        return;
      } catch (e) { /* fall through to the TV's REST API */ }
    }
    if (!ok) restLaunch(appId, cb);
  }
  function restLaunch(appId, cb) {
    request('POST', tvUrl('/api/v2/applications/' + appId), null, 6000, function (err, status) {
      if (err) return cb(err);
      if (status >= 200 && status < 300) return cb(null, 'rest');
      if (status === 404) installed[appId] = false;
      cb(new Error('TV said ' + status));
    });
  }
  function launchApp(app, cb) {
    var ids = app.ids.filter(function (id) { return installed[id] !== false; });
    if (!ids.length) ids = app.ids.slice();
    var i = 0;
    (function next() {
      if (i >= ids.length) return cb(new Error(app.name + ' is not installed on this TV'));
      var id = ids[i++];
      launchId(id, function (err, how) {
        if (err) return next();
        armed = true;
        note('launched', { app: app.key, id: id, how: how });
        cb(null, id);
      });
    })();
  }

  // Bring our home screen to the front: open TizenBrew straight into our module.
  function bringBack(reason) {
    lastBring = Date.now();
    relaunches++;
    note('bring-back', { reason: reason });
    try {
      if (tz && tz.ApplicationControl) {
        var parts = MODULE_NAME.split('/');
        var data = new tz.ApplicationControlData('module', [JSON.stringify({
          moduleName: parts.slice(1).join('/'), moduleType: parts[0], args: ''
        })]);
        tz.application.launchAppControl(
          new tz.ApplicationControl('http://tizen.org/appcontrol/operation/view', null, null, null, [data]),
          tbAppId,
          function () {},
          function (e) { noteErr('bring-back appcontrol', e); launchId(tbAppId, function () {}); }
        );
        return;
      }
    } catch (e) { noteErr('bring-back', e); }
    launchId(tbAppId, function (err) { if (err) noteErr('bring-back launch', err); });
  }

  // which of ours / the known apps is visible right now
  function appState(appId, cb) {
    if (installed[appId] === false) return cb(null, false);
    requestJson('GET', tvUrl('/api/v2/applications/' + appId), null, 3000, function (err, status, j) {
      if (err) return cb(err);
      if (status === 404) { installed[appId] = false; return cb(null, false); }
      if (status !== 200 || !j) return cb(null, false);
      installed[appId] = true;
      cb(null, j.visible === true || j.visible === 'true');
    });
  }
  function foreground(cb) {
    var list = [{ key: 'ours', id: tbAppId }];
    for (var i = 0; i < apps.length; i++) for (var k = 0; k < apps[i].ids.length; k++) list.push({ key: apps[i].key, id: apps[i].ids[k] });
    var i2 = 0, failures = 0;
    (function next() {
      if (i2 >= list.length) return cb(failures === list.length ? new Error('TV API not answering') : null, 'none');
      var item = list[i2++];
      appState(item.id, function (err, visible) {
        if (err) { failures++; return next(); }
        if (visible) return cb(null, item.key);
        next();
      });
    })();
  }

  // ---- remote keys over the TV's own websocket (2016-2018 sets: port 8001, no token) ----------
  var ws = { sock: null, ready: false, queue: [], buf: '' };
  function wsFrame(text) {
    var payload = new Buffer(text, 'utf8');
    var len = payload.length;
    var head = len < 126 ? new Buffer(2) : new Buffer(4);
    head[0] = 0x81;
    if (len < 126) { head[1] = 0x80 | len; } else { head[1] = 0x80 | 126; head.writeUInt16BE(len, 2); }
    var mask = crypto.randomBytes(4);
    var masked = new Buffer(len);
    for (var i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
    return Buffer.concat([head, mask, masked]);
  }
  function wsConnect() {
    if (ws.sock) return;
    var name = new Buffer('Jarvis TV').toString('base64');
    var key = crypto.randomBytes(16).toString('base64');
    var sock = net.connect(TV_PORT, TV_HOST);
    ws.sock = sock; ws.ready = false; ws.buf = '';
    var upgraded = false;
    sock.setTimeout(45000);
    sock.on('connect', function () {
      sock.write('GET /api/v2/channels/samsung.remote.control?name=' + name + ' HTTP/1.1\r\n' +
        'Host: ' + TV_HOST + ':' + TV_PORT + '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: ' + key + '\r\nSec-WebSocket-Version: 13\r\n\r\n');
    });
    sock.on('data', function (d) {
      ws.buf += d.toString('utf8');
      if (!upgraded) {
        if (ws.buf.indexOf('\r\n\r\n') < 0) return;
        if (!/^HTTP\/1\.1 101/.test(ws.buf)) { noteErr('remote', new Error('no websocket upgrade')); sock.destroy(); return; }
        upgraded = true;
      }
      if (ws.buf.indexOf('ms.channel.unauthorized') >= 0) { noteErr('remote', new Error('the TV said no (Allow was not pressed)')); sock.destroy(); return; }
      if (!ws.ready && ws.buf.indexOf('ms.channel.connect') >= 0) {
        ws.ready = true; ws.buf = '';
        note('remote-connected');
        while (ws.queue.length) sock.write(wsFrame(ws.queue.shift()));
      }
      if (ws.buf.length > 20000) ws.buf = '';
    });
    sock.on('timeout', function () { sock.destroy(); });
    sock.on('error', function (e) { noteErr('remote', e); });
    sock.on('close', function () { ws.sock = null; ws.ready = false; });
  }
  function pressKey(keyName) {
    var msg = JSON.stringify({ method: 'ms.remote.control', params: { Cmd: 'Click', DataOfCmd: keyName, Option: 'false', TypeOfRemote: 'SendRemoteKey' } });
    if (ws.ready && ws.sock) ws.sock.write(wsFrame(msg));
    else { ws.queue.push(msg); if (ws.queue.length > 20) ws.queue.shift(); wsConnect(); }
  }

  // ---------------------------------------------------------------------------------------------
  // watcher: bring our screen back when an app closes or Home is pressed
  var fg = 'unknown', leftFrom = null, goneCount = 0, armed = false, lastBring = 0, relaunches = 0, paused = false;
  var appSince = 0, survivedApp = { app: null, seconds: 0 };
  function watch() {
    foreground(function (err, now) {
      if (err) { if (fg !== 'tv-api-down') note('tv-api-down', err.message); fg = 'tv-api-down'; return schedule(); }
      if (now !== fg) {
        note('foreground', { from: fg, to: now });
        if (now !== 'none' && now !== 'ours') appSince = Date.now();
        if (fg !== 'none' && fg !== 'ours' && fg !== 'unknown' && fg !== 'tv-api-down' && appSince) {
          var secs = Math.round((Date.now() - appSince) / 1000);
          if (secs > survivedApp.seconds) survivedApp = { app: fg, seconds: secs, at: new Date().toISOString() };
        }
        if (now !== 'none') { armed = true; goneCount = 0; }
        else leftFrom = fg;
        fg = now;
      }
      if (now !== 'none' && now !== 'ours' && appSince) {
        var s = Math.round((Date.now() - appSince) / 1000);
        if (s > survivedApp.seconds) survivedApp = { app: now, seconds: s, at: new Date().toISOString() };
      }
      if (now === 'none') {
        goneCount++;
        if (goneCount === GONE_CHECKS && armed && !paused) {
          if (leftFrom === 'ours' && Date.now() - lastBring < REARM_MS) {
            armed = false; // Home pressed again right after we came back: leave Samsung's bar alone
            note('stay-on-samsung-bar');
          } else {
            armed = false;
            bringBack('nothing of ours on screen');
          }
        }
      }
      schedule();
    });
  }
  function schedule() { setTimeout(watch, WATCH_MS); }

  // ---------------------------------------------------------------------------------------------
  // the relay: pairing, commands, heartbeat, tiles
  var paired = false, code = null, tiles = null, overlay = null, reloadAt = 0, appCode = {};

  function hello(cb) {
    var model = '';
    try { model = tz.systeminfo.getCapability('http://tizen.org/system/model_name'); } catch (e) {}
    requestJson('POST', RELAY + '/api/hello', { id: ident.id, secret: ident.secret, model: model, version: KEEPER_VERSION }, 12000, function (err, status, j) {
      if (err || status !== 200 || !j) {
        if (status === 403) { // the relay forgot us or we were unpaired: start over with a new identity
          try { fs.unlinkSync(STATE_FILE); } catch (e) {}
          ident = loadIdentity();
        }
        return cb(err || new Error('hello ' + status));
      }
      paired = !!j.paired; code = j.paired ? null : j.code;
      cb(null);
    });
  }

  function fetchTiles(cb) {
    requestJson('GET', RELAY + '/api/tiles?id=' + encodeURIComponent(ident.id) + '&secret=' + encodeURIComponent(ident.secret), null, 12000, function (err, status, j) {
      if (!err && status === 200 && j) {
        tiles = j;
        if (j.apps && j.apps.length) apps = j.apps;
        paired = !!j.paired; if (!paired && j.code) code = j.code;
      }
      if (cb) cb();
    });
  }

  function fetchAppCode() {
    ['app.js', 'app.css'].forEach(function (f) {
      request('GET', RELAY + '/tv/' + f, null, 15000, function (err, status, text) {
        if (!err && status === 200 && text) appCode[f] = text;
      });
    });
  }

  function runCommand(c) {
    var a = c.args || {};
    note('command', { cmd: c.cmd, args: a });
    switch (c.cmd) {
      case 'paired': paired = true; code = null; fetchTiles(); break;
      case 'refresh': fetchTiles(); fetchAppCode(); break;
      case 'reload': fetchAppCode(); reloadAt = Date.now(); break;
      case 'open': {
        var app = findApp(a.app);
        if (!app) { noteErr('open', new Error('unknown app ' + a.app)); break; }
        launchApp(app, function (err) { if (err) noteErr('open', err); });
        break;
      }
      case 'home': overlay = null; bringBack('jarvis asked'); break;
      case 'key': if (a.key) pressKey(String(a.key)); break;
      case 'volume': {
        var n = Math.max(1, Math.min(20, parseInt(a.steps || 2, 10)));
        for (var i = 0; i < n; i++) pressKey(a.dir === 'down' ? 'KEY_VOLDOWN' : 'KEY_VOLUP');
        break;
      }
      case 'mute': pressKey('KEY_MUTE'); break;
      case 'off': pressKey('KEY_POWER'); break;
      case 'show': overlay = { kind: a.kind || 'url', url: a.url || '', title: a.title || '', text: a.text || '', at: Date.now() }; bringBack('show ' + (a.title || a.kind || 'url')); break;
      case 'toast': overlay = { kind: 'toast', text: String(a.text || ''), at: Date.now() }; break;
      case 'pause': paused = true; break;
      case 'resume': paused = false; break;
    }
  }

  var pollBackoff = 5000;
  function pollLoop() {
    if (!paired) {
      hello(function (err) {
        if (err) { noteErr('hello', err); pollBackoff = Math.min(60000, pollBackoff * 2); return setTimeout(pollLoop, pollBackoff); }
        pollBackoff = 5000;
        if (paired) { fetchTiles(); return setTimeout(pollLoop, 100); }
        setTimeout(pollLoop, 5000); // waiting for Matt to send the code to Jarvis
      });
      return;
    }
    requestJson('GET', RELAY + '/api/poll?id=' + encodeURIComponent(ident.id) + '&secret=' + encodeURIComponent(ident.secret), null, 40000, function (err, status, j) {
      if (err || status !== 200 || !j) {
        if (status === 403) paired = false;
        if (err) noteErr('poll', err);
        pollBackoff = Math.min(60000, pollBackoff * 2);
        return setTimeout(pollLoop, pollBackoff);
      }
      pollBackoff = 5000;
      if (j.paired === false) { paired = false; code = j.code || code; }
      var cmds = j.commands || [];
      for (var i = 0; i < cmds.length; i++) { try { runCommand(cmds[i]); } catch (e) { noteErr('command', e); } }
      setTimeout(pollLoop, 50);
    });
  }

  function heartbeat() {
    if (paired) {
      var mem = 0; try { mem = Math.round(process.memoryUsage().rss / 1048576); } catch (e) {}
      requestJson('POST', RELAY + '/api/heartbeat', {
        id: ident.id, secret: ident.secret, version: KEEPER_VERSION,
        keeperUptime: Math.round((Date.now() - started) / 1000), mem: mem,
        foreground: fg, relaunches: relaunches, lastRelaunch: lastBring ? new Date(lastBring).toISOString() : null,
        survivedApp: survivedApp, paused: paused, events: events.slice(-15), errors: errors.slice(-5)
      }, 12000, function () {});
    }
    setTimeout(heartbeat, HB_MS);
  }

  // ---------------------------------------------------------------------------------------------
  // local server for our home screen page (http://127.0.0.1:8081 origin)
  function localServer() {
    var srv = http.createServer(function (req, res) {
      var u = urlMod.parse(req.url, true);
      function out(status, body, type) {
        res.writeHead(status, { 'Content-Type': type || 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
        res.end(typeof body === 'string' ? body : JSON.stringify(body));
      }
      if (u.pathname === '/state') {
        return out(200, {
          keeper: KEEPER_VERSION, paired: paired, code: code, tiles: tiles, overlay: overlay, reloadAt: reloadAt,
          fg: fg, paused: paused, apps: apps, installed: installed
        });
      }
      if (u.pathname === '/launch') {
        var app = findApp(u.query.app);
        if (!app) return out(404, { ok: false, error: 'unknown app' });
        return launchApp(app, function (err, id) { out(err ? 500 : 200, err ? { ok: false, error: err.message } : { ok: true, id: id }); });
      }
      if (u.pathname === '/key') { pressKey(String(u.query.key || '')); if (u.query.key === 'KEY_SOURCE' || u.query.key === 'KEY_HOME') armed = false; return out(200, { ok: true }); }
      if (u.pathname === '/overlay-done') { overlay = null; return out(200, { ok: true }); }
      if (u.pathname === '/app.js' || u.pathname === '/app.css') {
        var f = u.pathname.slice(1);
        if (!appCode[f]) return out(404, 'not cached', 'text/plain');
        return out(200, appCode[f], f === 'app.js' ? 'application/javascript' : 'text/css');
      }
      out(404, { error: 'not found' });
    });
    srv.on('error', function (e) { noteErr('local server', e); });
    srv.listen(LOCAL_PORT, '127.0.0.1');
    return srv;
  }

  function startAll() {
    note('start', { version: KEEPER_VERSION, tb: tbAppId, module: MODULE_NAME });
    g.__jarvisTvKeeper = { localServer: localServer(), state: function () { return { fg: fg, armed: armed, paired: paired, code: code, relaunches: relaunches, paused: paused, events: events, errors: errors }; } };
    fetchAppCode();
    setInterval(fetchAppCode, 30 * 60 * 1000);
    setInterval(fetchTiles, 10 * 60 * 1000);
    pollLoop();
    setTimeout(heartbeat, Math.min(15000, HB_MS));
    setTimeout(watch, 3000);
  }

  trySelfUpdate(function (replaced) { if (!replaced) startAll(); });
})(this);
