/* Jarvis TV screen = the DVD library, nothing else (Matt, 2026-12-22: "please just have it autolaunch to
 * the dvd library. i don't need the rest of the apps. i will still use the samsung smarthub for those").
 *
 * Opening TizenBrew (the Jarvis TV module is its autolaunch) lands here, and this page goes straight to
 * the library's TV mode (app/movies/tv/route.js on Jarvis, reached over the internet through the public
 * edge). The keeper (TizenBrew service on the TV, 127.0.0.1:8097) hands over the TV's own sign-in link
 * (relay /api/tiles -> library.url, paired TVs only), so the TV signs itself in at every launch and no
 * PIN is ever typed with the remote. No link yet (keeper still starting, not paired): the plain library
 * page, which asks for the username and PIN once and remembers them for 30 days.
 *
 * Back from the library's home page lands on this page again: that closes TizenBrew, back to Samsung's
 * Home bar. ES5 only (the 2018-era engine rules still apply to the keeper's copy of this file).
 */
(function () {
  if (window.__jarvisTvApp) return;
  window.__jarvisTvApp = true;

  var KEEPER = window.JARVIS_TV_KEEPER || 'http://127.0.0.1:8097';
  var LIBRARY = 'https://gmktec-jarvis.tail8696fc.ts.net:10000/movies/tv';
  var APP_VERSION = '2.0.0';
  var MEDIA_KEYS = ['MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaFastForward', 'MediaRewind', 'MediaStop'];
  var going = false, failTimer = null;

  function $(id) { return document.getElementById(id); }
  function exitApp() {
    try { tizen.application.getCurrentApplication().exit(); return; } catch (e) {}
    say('Press Home to leave.');
  }
  function say(text) { var m = $('jt-lib-msg'); if (m) m.textContent = text; }

  function screen() {
    var boot = $('boot'); if (boot) boot.parentNode.removeChild(boot);
    var css = document.createElement('style');
    css.textContent = 'html,body{margin:0;height:100%;background:#141414;color:#f2f2f2;font-family:"Samsung One","SamsungOne",Arial,sans-serif;overflow:hidden}' +
      '#jt-lib{position:absolute;left:0;right:0;top:36%;text-align:center}' +
      '#jt-lib h1{color:#e50914;font-size:80px;margin:0 0 28px 0}' +
      '#jt-lib p{font-size:34px;opacity:.85;margin:0}' +
      '#jt-lib-ver{position:absolute;right:40px;bottom:30px;font-size:20px;opacity:.35}';
    document.head.appendChild(css);
    var box = document.createElement('div'); box.id = 'jt-lib';
    var h = document.createElement('h1'); h.textContent = 'Movies & TV';
    var p = document.createElement('p'); p.id = 'jt-lib-msg'; p.textContent = 'Opening the DVD library...';
    box.appendChild(h); box.appendChild(p);
    var v = document.createElement('div'); v.id = 'jt-lib-ver'; v.textContent = 'Jarvis TV ' + APP_VERSION;
    document.body.appendChild(box); document.body.appendChild(v);
  }

  // The TV's sign-in link from the keeper, or null. Gives up after `tries` x 1 s (keeper still starting).
  function signInLink(tries, cb) {
    var x = new XMLHttpRequest(), done = false;
    function fin(url) { if (done) return; done = true; cb(url); }
    function again() { if (done) return; done = true; if (tries > 1) setTimeout(function () { signInLink(tries - 1, cb); }, 1000); else cb(null); }
    try { x.open('GET', KEEPER + '/state', true); } catch (e) { return again(); }
    x.timeout = 2500;
    x.onload = function () {
      var j = null; try { j = JSON.parse(x.responseText); } catch (e) {}
      var url = j && j.tiles && j.tiles.library && j.tiles.library.url;
      if (url && /^https:\/\//.test(url)) return fin(url);
      // Keeper up and paired but its tiles not fetched yet: give it a moment. Not paired: no link coming.
      if (j && j.paired === false) return fin(null);
      again();
    };
    x.onerror = again; x.ontimeout = again;
    try { x.send(); } catch (e) { again(); }
  }

  function go() {
    if (going) return;
    going = true;
    say('Opening the DVD library...');
    clearTimeout(failTimer);
    failTimer = setTimeout(function () {
      going = false;
      say('Can\'t reach the DVD library right now. Check the TV is online, then press OK to try again.');
    }, 30000);
    signInLink(6, function (url) { location.href = url || LIBRARY; });
  }

  function start() {
    screen();
    try { for (var i = 0; i < MEDIA_KEYS.length; i++) { try { tizen.tvinputdevice.registerKey(MEDIA_KEYS[i]); } catch (e) {} } } catch (e) {}
    document.addEventListener('keydown', function (e) {
      if (e.keyCode === 10009) { e.preventDefault(); exitApp(); }
      else if (e.keyCode === 13) { e.preventDefault(); going = false; go(); }
    });
    // Came back here with Back from the library = leaving (a fresh launch is type 0, so it never exits at start).
    var back = false;
    try { back = performance.navigation.type === 2; } catch (e) {}
    window.addEventListener('pageshow', function (ev) { if (ev.persisted) exitApp(); });
    if (back) { exitApp(); return; }
    setTimeout(go, 200);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
