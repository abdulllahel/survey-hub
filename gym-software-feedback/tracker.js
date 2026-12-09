/*
 * Tracker (global) - passive behaviour telemetry for the Liftlane demo survey.
 * Defensive purpose: lets the owner's own form measure how a response was produced.
 * Nothing is sent anywhere; data stays in memory until snapshot() is called.
 *
 * API:
 *   Tracker.stepEnter(i, {words, overflow})  step i (0-9) became visible
 *   Tracker.stepLeave(i)                     step i was left
 *   Tracker.captchaShown()                   a new picture was drawn
 *   Tracker.captchaAttempt(ok)               an answer was checked on step 2
 *   await Tracker.snapshot()                 plain object, see gym-spec.md
 */
var Tracker = (function () {
  "use strict";

  var now = function () {
    try { return performance.now(); } catch (e) { return Date.now(); }
  };
  var t0 = now();

  var COUNTED = { click: 1, input: 1, change: 1, keydown: 1, pointerdown: 1 };
  var AUTO_RE = /^\$?cdc_|selenium|webdriver|__driver|__nightmare|callPhantom|_phantom|domAutomation|__playwright|__pw_|puppeteer/i;

  var firstInteraction = null;
  var steps = [];
  var openSteps = {}; // i -> {start, words, overflow}
  var events = { trusted: 0, untrusted: 0, untrustedTypes: {} };
  var pointer = { moves: 0, touches: 0, clicks: 0, teleports: 0, eligible: 0, deadCenter: 0, straightSegs: [] };
  var segment = [];
  var keys = { down: 0, printable: 0, tab: 0, intervals: [], perField: {} };
  var lastPrintable = { field: null, t: 0 };
  var paste = { count: 0, chars: 0 };
  var typed = {};
  var focused = [];
  var scrolls = 0, wheels = 0, touchMoves = 0;
  var captcha = { attempts: 0, fails: 0, solvedMs: null, keydownsInField: 0 };
  var captchaShownAt = null;

  function safe(fn) {
    return function (ev) {
      try { fn(ev); } catch (e) { /* never throw */ }
    };
  }

  function fieldName(el) {
    try {
      if (!el) return "";
      return el.name || el.id || "";
    } catch (e) { return ""; }
  }

  function markInteraction() {
    if (firstInteraction === null) firstInteraction = Math.round(now() - t0);
  }

  // ----- generic event counting + first interaction -----
  function onCounted(ev) {
    if (!COUNTED[ev.type]) return;
    if (ev.isTrusted) {
      events.trusted++;
    } else {
      events.untrusted++;
      events.untrustedTypes[ev.type] = (events.untrustedTypes[ev.type] || 0) + 1;
    }
  }

  function onPointerMove(ev) {
    if (ev.pointerType === "touch") return;
    pointer.moves++;
    if (segment.length < 500) segment.push({ x: ev.clientX, y: ev.clientY });
  }

  function onPointerDown(ev) {
    markInteraction();
    if (ev.pointerType === "touch") {
      pointer.touches++;
      return;
    }
    pointer.clicks++;
    if (segment.length === 0) {
      pointer.teleports++;
    } else if (segment.length >= 8) {
      var first = segment[0], last = segment[segment.length - 1];
      var straight = Math.hypot(last.x - first.x, last.y - first.y);
      if (straight > 80) {
        var len = 0;
        for (var k = 1; k < segment.length; k++) {
          len += Math.hypot(segment[k].x - segment[k - 1].x, segment[k].y - segment[k - 1].y);
        }
        pointer.straightSegs.push(len / straight);
      }
    }
    segment = [];
    var el = ev.target;
    if (el && el.getBoundingClientRect) {
      var r = el.getBoundingClientRect();
      if (r.width > 20 && r.height > 10) {
        pointer.eligible++;
        var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        if (Math.abs(ev.clientX - cx) <= 1.5 && Math.abs(ev.clientY - cy) <= 1.5) pointer.deadCenter++;
      }
    }
  }

  function onKeyDown(ev) {
    markInteraction();
    keys.down++;
    var name = fieldName(ev.target);
    if (ev.key === "Tab") keys.tab++;
    if (name) keys.perField[name] = (keys.perField[name] || 0) + 1;
    if (name === "captcha") captcha.keydownsInField++;
    var printable = typeof ev.key === "string" && ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey;
    if (printable) {
      keys.printable++;
      var t = now();
      if (lastPrintable.field === name && lastPrintable.t) {
        var gap = t - lastPrintable.t;
        if (gap < 1500 && keys.intervals.length < 2000) keys.intervals.push(Math.round(gap * 10) / 10);
      }
      lastPrintable.field = name;
      lastPrintable.t = t;
    }
  }

  function onPaste(ev) {
    paste.count++;
    try {
      var text = ev.clipboardData && ev.clipboardData.getData("text");
      if (text) paste.chars += text.length;
    } catch (e) { /* ignore */ }
  }

  function onInput(ev) {
    markInteraction();
    var it = ev.inputType;
    if (typeof it === "string" && it.indexOf("insertText") === 0) {
      var name = fieldName(ev.target);
      if (name) typed[name] = (typed[name] || 0) + 1;
    }
  }

  function onFocusIn(ev) {
    var name = fieldName(ev.target);
    if (name && focused.indexOf(name) === -1) focused.push(name);
  }

  function listen(target, type, fn, opts) {
    try {
      target.addEventListener(type, safe(fn), opts);
    } catch (e) { /* ignore */ }
  }

  try {
    var cap = { capture: true, passive: true };
    ["click", "input", "change", "keydown", "pointerdown"].forEach(function (t) {
      listen(document, t, onCounted, cap);
    });
    listen(document, "pointermove", onPointerMove, cap);
    listen(document, "pointerdown", onPointerDown, cap);
    listen(document, "keydown", onKeyDown, cap);
    listen(document, "paste", onPaste, cap);
    listen(document, "input", onInput, cap);
    listen(document, "click", markInteraction, cap);
    listen(document, "focusin", onFocusIn, cap);
    listen(window, "scroll", function () { scrolls++; markInteraction(); }, cap);
    listen(document, "wheel", function () { wheels++; markInteraction(); }, cap);
    listen(document, "touchmove", function () { touchMoves++; }, cap);
    listen(document, "touchstart", markInteraction, cap);
  } catch (e) { /* ignore */ }

  // ----- environment -----
  function collectAutomationKeys() {
    var found = [];
    function add(n) {
      if (typeof n === "string" && AUTO_RE.test(n) && n !== "webdriver" && found.indexOf(n) === -1 && found.length < 20) found.push(n);
    }
    try { Object.getOwnPropertyNames(window).forEach(add); } catch (e) { /* ignore */ }
    try { Object.getOwnPropertyNames(document).forEach(add); } catch (e) { /* ignore */ }
    try {
      var attrs = document.documentElement.attributes;
      for (var i = 0; i < attrs.length; i++) {
        var n = attrs[i].name;
        if (AUTO_RE.test(n) && found.indexOf(n) === -1 && found.length < 20) found.push(n);
      }
    } catch (e) { /* ignore */ }
    return found;
  }

  function webglRenderer() {
    try {
      var c = document.createElement("canvas");
      var gl = c.getContext("webgl") || c.getContext("experimental-webgl");
      if (!gl) return null;
      var ext = gl.getExtension("WEBGL_debug_renderer_info");
      if (!ext) return null;
      return String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL));
    } catch (e) { return null; }
  }

  async function collectEnv() {
    var nav = (typeof navigator !== "undefined") ? navigator : {};
    var ua = "";
    try { ua = String(nav.userAgent || ""); } catch (e) { /* ignore */ }
    var env = {
      webdriver: null, ua: ua, languages: [], pluginsCount: 0, hasChrome: false,
      outerW: null, outerH: null, innerW: null, innerH: null, maxTouch: 0,
      mobileUA: /Android|iPhone|iPad|iPod|Mobile/i.test(ua),
      automationKeys: [], webglRenderer: null, notificationPermission: null, permissionsState: null
    };
    try { env.webdriver = nav.webdriver === undefined ? null : !!nav.webdriver; } catch (e) { /* ignore */ }
    try { env.languages = Array.prototype.slice.call(nav.languages || []); } catch (e) { /* ignore */ }
    try { env.pluginsCount = nav.plugins ? nav.plugins.length : 0; } catch (e) { /* ignore */ }
    try { env.hasChrome = !!window.chrome; } catch (e) { /* ignore */ }
    try { env.outerW = window.outerWidth; env.outerH = window.outerHeight; } catch (e) { /* ignore */ }
    try { env.innerW = window.innerWidth; env.innerH = window.innerHeight; } catch (e) { /* ignore */ }
    try { env.maxTouch = nav.maxTouchPoints || 0; } catch (e) { /* ignore */ }
    try { env.automationKeys = collectAutomationKeys(); } catch (e) { /* ignore */ }
    try { env.webglRenderer = webglRenderer(); } catch (e) { /* ignore */ }
    try { env.notificationPermission = (window.Notification && window.Notification.permission) || null; } catch (e) { /* ignore */ }
    try {
      var p = await navigator.permissions.query({ name: "notifications" });
      env.permissionsState = p.state;
    } catch (e) { env.permissionsState = null; }
    return env;
  }

  // ----- public API -----
  function stepEnter(i, info) {
    try {
      info = info || {};
      openSteps[i] = { start: now(), words: info.words | 0, overflow: !!info.overflow };
    } catch (e) { /* ignore */ }
  }

  function stepLeave(i) {
    try {
      var s = openSteps[i];
      if (!s) return;
      steps.push({ i: i, durMs: Math.round(now() - s.start), words: s.words, overflow: s.overflow });
      delete openSteps[i];
    } catch (e) { /* ignore */ }
  }

  function captchaShown() {
    try { captchaShownAt = now(); } catch (e) { /* ignore */ }
  }

  function captchaAttempt(ok) {
    try {
      captcha.attempts++;
      if (ok) {
        if (captchaShownAt !== null) captcha.solvedMs = Math.round(now() - captchaShownAt);
      } else {
        captcha.fails++;
      }
    } catch (e) { /* ignore */ }
  }

  async function snapshot() {
    var env;
    try { env = await collectEnv(); } catch (e) { env = {}; }
    var t = now();
    var allSteps = steps.map(function (s) { return { i: s.i, durMs: s.durMs, words: s.words, overflow: s.overflow }; });
    // include a step still open (not mutated)
    Object.keys(openSteps).forEach(function (k) {
      var s = openSteps[k];
      allSteps.push({ i: Number(k), durMs: Math.round(t - s.start), words: s.words, overflow: s.overflow });
    });
    return {
      totalMs: Math.round(t - t0),
      firstInteractionMs: firstInteraction,
      steps: allSteps,
      events: {
        trusted: events.trusted,
        untrusted: events.untrusted,
        untrustedTypes: Object.assign({}, events.untrustedTypes)
      },
      pointer: {
        moves: pointer.moves, touches: pointer.touches, clicks: pointer.clicks,
        teleports: pointer.teleports, eligible: pointer.eligible, deadCenter: pointer.deadCenter,
        straightSegs: pointer.straightSegs.slice()
      },
      keys: {
        down: keys.down, printable: keys.printable, tab: keys.tab,
        intervals: keys.intervals.slice(), perField: Object.assign({}, keys.perField)
      },
      paste: { count: paste.count, chars: paste.chars },
      typed: Object.assign({}, typed),
      focused: focused.slice(),
      scrolls: scrolls, wheels: wheels, touchMoves: touchMoves,
      captcha: {
        attempts: captcha.attempts, fails: captcha.fails,
        solvedMs: captcha.solvedMs, keydownsInField: captcha.keydownsInField
      },
      env: env
    };
  }

  return {
    stepEnter: stepEnter,
    stepLeave: stepLeave,
    captchaShown: captchaShown,
    captchaAttempt: captchaAttempt,
    snapshot: snapshot
  };
})();
