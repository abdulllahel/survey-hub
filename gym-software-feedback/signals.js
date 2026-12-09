/*
 * signals.js  -  global `Detector`  (Liftlane survey demo)
 *
 * Defensive purpose: scores how automated a completed survey session looks, so the
 * owner of the form can see which hints fired and why. Heuristic only; every check
 * runs in the browser and can be wrong or bypassed. No network, no eval.
 *
 * API
 *   Detector.analyze({ telemetry, answers, meta: { currentYear } }) -> report (synchronous, never throws)
 *     report = {
 *       score: 0-100 int, verdict: "Likely human" | "Suspicious" | "Likely automated",
 *       counts: { checked (= hit + pass), hit, pass, na, serverOnly },
 *       signals: [{ id, category, name, weight, state: "hit"|"pass"|"na",
 *                   observed, what, why, limits, platforms }],
 *       serverOnly: [{ name, what, why, platforms }],
 *       formula: "text"
 *     }
 *     Score = round(100 * (1 - product over hit signals of (1 - weight))).
 *     Missing telemetry or answers give state "na" for the affected signals.
 *     Reads and then updates localStorage key `liftlane_bot_history`.
 *   Detector.platformTable -> [{ platform, methods, sourceUrl, verified }]
 *     (sourceUrl is "" when no public source was found).
 *
 * Platform claims come only from the research notes; where nothing was confirmed the text says so.
 */
var Detector = (function () {
  "use strict";

  var HISTORY_KEY = "liftlane_bot_history";
  var NONE = "No platform documentation found in the sources we checked.";
  var CATS = ["Automation fingerprints", "Timing", "Mouse, touch and keyboard", "Form behaviour", "Answer quality", "Repeats"];

  /* ---------------- helpers ---------------- */
  function isObj(x) { return x !== null && typeof x === "object"; }
  function num(v) { if (v === null || v === undefined || v === "" || typeof v === "boolean") return null; var n = Number(v); return isFinite(n) ? n : null; }
  function str(v) { return v === null || v === undefined ? "" : String(v).trim(); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function r1(n) { return Math.round(n * 10) / 10; }
  function r2(n) { return Math.round(n * 100) / 100; }
  function secs(ms) { return r1(ms / 1000) + "s"; }
  function mean(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return a.length ? s / a.length : 0; }
  function stdev(a) { var m = mean(a), s = 0; for (var i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m); return a.length ? Math.sqrt(s / a.length) : 0; }
  function entropy(s) {
    if (!s) return 0;
    var c = {}, i, h = 0;
    for (i = 0; i < s.length; i++) c[s[i]] = (c[s[i]] || 0) + 1;
    for (var k in c) { var p = c[k] / s.length; h -= p * Math.log(p) / Math.LN2; }
    return h;
  }
  function wordsOf(s) { return (String(s || "").toLowerCase().match(/[a-z0-9']+/g) || []); }
  function jaccard(a, b) {
    var A = {}, B = {}, i, inter = 0, uni = 0, k;
    for (i = 0; i < a.length; i++) A[a[i]] = 1;
    for (i = 0; i < b.length; i++) B[b[i]] = 1;
    for (k in A) { uni++; if (B[k]) inter++; }
    for (k in B) { if (!A[k]) uni++; }
    return uni ? inter / uni : 0;
  }
  function hashStr(s) {
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return String(h >>> 0);
  }
  function R(state, observed, weight) { return { state: state, observed: observed, weight: weight }; }
  function NA(why) { return R("na", "Not enough data: " + why); }

  /* ---------------- text-quality helpers ---------------- */
  function gibberishFlags(text) {
    var t = String(text || "").toLowerCase(), flags = [];
    var letters = t.replace(/[^a-z]/g, "");
    if (letters.length < 12) return flags;
    var vowels = (letters.match(/[aeiou]/g) || []).length, vr = vowels / letters.length;
    if (vr < 0.2 || vr > 0.65) flags.push("vowel ratio " + r2(vr));
    if (/[bcdfghjklmnpqrstvwxz]{7,}/.test(t)) flags.push("long consonant run");
    if (/(.)\1{4,}/.test(t.replace(/\s/g, ""))) flags.push("repeated characters");
    if (/qwert|werty|asdf|sdfg|dfgh|fghj|ghjk|hjkl|zxcv|xcvb|cvbn|vbnm|qazw|wsxe/.test(t.replace(/[^a-z]/g, ""))) flags.push("keyboard run");
    var h = entropy(t.replace(/\s/g, ""));
    if (t.length >= 20 && h < 2.2) flags.push("very low entropy " + r2(h));
    var ws = wordsOf(t).filter(function (w) { return w.length >= 4; });
    if (ws.length >= 3) {
      var noVowel = ws.filter(function (w) { return !/[aeiouy]/.test(w); }).length;
      if (noVowel / ws.length > 0.4) flags.push("many words without vowels");
    }
    return flags;
  }
  function isGibberish(flags) {
    return flags.length >= 2 || flags.indexOf("keyboard run") >= 0 || flags.indexOf("repeated characters") >= 0;
  }

  var HARD_LLM = [/as an ai( language model)?/i, /i'?m sorry, but/i, /i am sorry, but/i, /\bcertainly!/i, /i (can(?:no|')t|cannot) (assist|help) with/i];
  var SOFT_LLM = ["delve", "tapestry", "seamless", "robust", "leverage", "game-changer", "streamline", "comprehensive", "holistic", "testament", "moreover", "furthermore"];
  var DISPOSABLE = ["mailinator", "guerrillamail", "10minutemail", "tempmail", "yopmail", "trashmail", "sharklasers", "getnada", "throwaway"];

  /* ---------------- option lists for the "same position" check ---------------- */
  var GROUPS = {
    role: ["owner", "manager", "trainer", "front desk", "other"],
    support: ["email", "chat", "phone", "help centre"],
    gym_size: ["solo", "small", "medium", "large"],
    frequency: ["daily", "weekly", "monthly", "rarely"],
    locations: ["1", "2-5", "6+"],
    price: ["too expensive", "fair", "good value", "very cheap"],
    renew: ["definitely", "probably", "not sure", "probably not", "definitely not"]
  };
  function optionIndex(group, value) {
    var list = GROUPS[group], v = str(value).toLowerCase().replace(/\s+/g, " ");
    if (!v) return null;
    var i;
    for (i = 0; i < list.length; i++) if (v === list[i]) return i;
    if (group === "gym_size") for (i = 0; i < list.length; i++) if (v.indexOf(list[i]) === 0) return i;
    if (group === "locations") { if (/^2/.test(v)) return 1; if (/^6/.test(v)) return 2; if (v === "one") return 0; }
    return null;
  }
  var SIZE_RANGE = { solo: [0, 30], small: [31, 300], medium: [301, 1500], large: [1501, Infinity] };

  /* ---------------- signal definitions ---------------- */
  var D = [];
  function def(id, category, name, weight, text, fn) {
    D.push({ id: id, category: category, name: name, weight: weight, what: text[0], why: text[1], limits: text[2], platforms: text[3], fn: fn });
  }

  /* ===== Automation fingerprints ===== */
  var C1 = CATS[0];
  var P_FP = "Prolific's bot authenticity checks (Feb 2026) are documented to use automated-environment signals. Specific fingerprints are not confirmed in public documentation we checked for Google Forms, Typeform, SurveyMonkey, Qualtrics, Jotform, Microsoft Forms, Alchemer or Formstack.";

  def("webdriver", C1, "Browser reports it is automated (navigator.webdriver)", 0.9,
    ["Reads navigator.webdriver, a standard flag that browsers set to true when they are controlled by WebDriver-style tooling.",
     "A person using a normal browser session does not have this flag set, so true is a strong sign of scripted control.",
     "Some accessibility, testing or enterprise setups legitimately set it, and a script can hide or change the flag, so a false value proves nothing.", P_FP],
    function (c) {
      var e = c.env; if (!e || e.webdriver === undefined || e.webdriver === null) return NA("the browser did not report navigator.webdriver.");
      return e.webdriver === true ? R("hit", "navigator.webdriver = true") : R("pass", "navigator.webdriver = " + e.webdriver);
    });

  def("autokeys", C1, "Known automation variables found in the page", 0.85,
    ["Looks for property names on window, document and the root element that match known automation tools (for example cdc_, selenium, __playwright, puppeteer, callPhantom).",
     "Those names are left behind by common driver and headless tooling and are not present in ordinary browsing.",
     "A browser extension could add a similarly named property by accident, and a careful tool can remove or rename them, so absence is not proof of a person.", P_FP],
    function (c) {
      var e = c.env; if (!e || !Array.isArray(e.automationKeys)) return NA("no environment scan was recorded.");
      return e.automationKeys.length ? R("hit", e.automationKeys.length + " found: " + e.automationKeys.slice(0, 5).join(", ")) : R("pass", "0 automation-style names found");
    });

  def("headlessua", C1, "Browser name says headless or automation tool", 0.8,
    ["Matches the user-agent text against names such as HeadlessChrome, PhantomJS, SlimerJS, Puppeteer and Playwright.",
     "Real visitors rarely run a browser whose own name announces that it has no window or is driven by a tool.",
     "The user-agent is a plain text header that any client can set to anything, so a clean value is weak evidence. Some legitimate monitoring tools use these names openly.", P_FP],
    function (c) {
      var e = c.env; if (!e || !str(e.ua)) return NA("no user-agent was recorded.");
      return /HeadlessChrome|PhantomJS|SlimerJS|Puppeteer|Playwright/i.test(e.ua) ? R("hit", "user-agent: " + e.ua.slice(0, 80)) : R("pass", "user-agent has no automation-tool name");
    });

  def("nochrome", C1, "Claims to be Chrome but lacks the Chrome object", 0.25,
    ["Checks whether a user-agent that says Chrome (not Edge, Opera or Chrome on iOS) also has the window.chrome object that real Chrome provides.",
     "Some headless or stripped-down browsers send a Chrome-style user-agent without the matching internal object.",
     "Some privacy tools and embedded views also remove it, and a script can add a fake one, so this is only a weak hint.", P_FP],
    function (c) {
      var e = c.env; if (!e || !str(e.ua) || e.hasChrome === undefined || e.hasChrome === null) return NA("user-agent or window.chrome info missing.");
      var chromeUA = /Chrome\//.test(e.ua) && !/Edg\/|OPR\/|CriOS/.test(e.ua);
      if (!chromeUA) return R("pass", "user-agent is not a plain Chrome string, check does not apply");
      return e.hasChrome ? R("pass", "Chrome user-agent and window.chrome present") : R("hit", "Chrome user-agent but window.chrome missing");
    });

  def("nolangs", C1, "Browser reports no languages", 0.25,
    ["Reads navigator.languages, the ordered list of languages a person set in their browser.",
     "Every normal browser has at least one language, an empty list is typical of minimal or headless setups.",
     "A tool can set any list it likes, and a few hardened browsers return odd values, so this is only a weak hint.", P_FP],
    function (c) {
      var e = c.env; if (!e || !Array.isArray(e.languages)) return NA("language list was not recorded.");
      return e.languages.length === 0 ? R("hit", "navigator.languages is empty") : R("pass", e.languages.length + " language(s): " + e.languages.slice(0, 3).join(", "));
    });

  def("noplugins", C1, "Desktop browser with no plugins", 0.1,
    ["Counts navigator.plugins on a desktop user-agent.",
     "Older headless browsers exposed zero plugins, desktop browsers normally list some.",
     "Modern browsers and privacy settings often report a short or empty list for real people, so the weight is very low.", P_FP],
    function (c) {
      var e = c.env; if (!e || num(e.pluginsCount) === null || !str(e.ua)) return NA("plugin count or user-agent missing.");
      if (e.mobileUA) return R("pass", "mobile user-agent, check does not apply");
      return e.pluginsCount === 0 ? R("hit", "desktop user-agent with 0 plugins") : R("pass", e.pluginsCount + " plugins");
    });

  def("zerowindow", C1, "Browser window has zero size", 0.25,
    ["Reads window.outerWidth and window.outerHeight, the size of the whole browser window.",
     "A window with an outer size of 0 is typical of some headless or off-screen set-ups, real windows have a size.",
     "Some embedded frames and mobile views report 0 for legitimate users, and a tool can set any size, so it is a weak hint.", P_FP],
    function (c) {
      var e = c.env; if (!e || num(e.outerW) === null || num(e.outerH) === null) return NA("window size was not recorded.");
      return (e.outerW === 0 || e.outerH === 0) ? R("hit", "outer window " + e.outerW + " x " + e.outerH) : R("pass", "outer window " + e.outerW + " x " + e.outerH);
    });

  def("softwaregl", C1, "Software graphics renderer", 0.15,
    ["Reads the WebGL renderer name and looks for software renderers such as SwiftShader or llvmpipe.",
     "Headless browsers on servers often have no graphics card and fall back to a software renderer.",
     "Real people also hit software rendering on virtual machines, remote desktops or with graphics acceleration turned off, so the weight is low.", P_FP],
    function (c) {
      var e = c.env; if (!e || !str(e.webglRenderer)) return NA("the WebGL renderer name is not available.");
      return /SwiftShader|llvmpipe|Mesa OffScreen|software/i.test(e.webglRenderer) ? R("hit", "renderer: " + e.webglRenderer.slice(0, 80)) : R("pass", "renderer: " + e.webglRenderer.slice(0, 80));
    });

  def("permquirk", C1, "Notification permission inconsistency", 0.25,
    ["Compares Notification.permission with what the Permissions API reports for notifications.",
     "In some headless setups Notification.permission says denied while the Permissions API says prompt, a mismatch real browsers do not show.",
     "This quirk is specific to certain browser versions and can be patched, so it can miss automation and, rarely, flag a normal browser.", P_FP],
    function (c) {
      var e = c.env; if (!e || !str(e.notificationPermission) || !str(e.permissionsState)) return NA("notification permission data not available.");
      return (e.notificationPermission === "denied" && e.permissionsState === "prompt") ? R("hit", "Notification.permission denied but Permissions API prompt") : R("pass", "Notification " + e.notificationPermission + ", Permissions API " + e.permissionsState);
    });

  def("touchmismatch", C1, "Mobile browser with no touch support", 0.25,
    ["Compares a mobile user-agent with navigator.maxTouchPoints.",
     "A phone browser always has touch points, a mobile user-agent with zero suggests a desktop browser pretending to be a phone.",
     "Developer tools device emulation and some remote-control tools produce the same mismatch for honest reasons, and a tool can fake touch points.", P_FP],
    function (c) {
      var e = c.env; if (!e || num(e.maxTouch) === null || e.mobileUA === undefined) return NA("touch or mobile-UA info missing.");
      if (!e.mobileUA) return R("pass", "desktop user-agent, check does not apply");
      return e.maxTouch === 0 ? R("hit", "mobile user-agent but maxTouchPoints = 0") : R("pass", "mobile user-agent, maxTouchPoints = " + e.maxTouch);
    });

  /* ===== Timing ===== */
  var C2 = CATS[1];
  var P_TIME = "Qualtrics (Response Quality, speeding) and SurveyMonkey (Response Quality, speeding) document timing screens. Prolific says very fast or slow completions need review rather than automatic rejection. Qualtrics also does not block flagged responses. Other platforms: not confirmed in public documentation we checked.";

  def("totaltime", C2, "Total completion time", 0.85,
    ["Measures time from page load to submit for all ten steps.",
     "Ten steps including reading, a picture check and two written answers take a person well over a minute, finishing in seconds points to a script.",
     "A browser auto-filling or a very fast respondent can be quick, and a script can simply wait, so this is a flag for review not proof. Under 20 seconds scores 0.85, under 40 seconds scores 0.5.", P_TIME],
    function (c) {
      var t = num(c.t.totalMs); if (t === null) return NA("total time was not recorded.");
      if (t < 20000) return R("hit", "total " + secs(t) + " (under 20s)", 0.85);
      if (t < 40000) return R("hit", "total " + secs(t) + " (under 40s)", 0.5);
      return R("pass", "total " + secs(t));
    });

  def("faststeps", C2, "Several steps finished faster than they can be read", 0.6,
    ["Counts steps where time on the step was shorter than the larger of 1.2 seconds or the time to read its words at 900 words per minute.",
     "Three or more such steps means the respondent moved on before the text could be read.",
     "Returning visitors, autofill and people skimming can do this, and a script can wait on each step, so it is a hint rather than proof.", P_TIME],
    function (c) {
      var s = arr(c.t.steps).filter(function (x) { return isObj(x) && num(x.durMs) !== null; });
      if (s.length < 3) return NA("fewer than 3 timed steps were recorded.");
      var n = 0;
      s.forEach(function (x) { var th = Math.max(1200, (num(x.words) || 0) / 900 * 60000); if (x.durMs < th) n++; });
      return n >= 3 ? R("hit", n + " of " + s.length + " steps faster than the reading threshold") : R("pass", n + " of " + s.length + " steps faster than the reading threshold");
    });

  def("uniform", C2, "Suspiciously even time on each step", 0.5,
    ["Calculates how much the time per step varies (coefficient of variation) across at least 8 steps.",
     "People spend very different amounts of time on a short form and on a text box, scripts often use a fixed delay per step.",
     "A person working steadily through easy steps can be fairly even, and a script can add random delays, so the weight is moderate.", "No platform documentation found in the sources we checked (timing screens are documented, but not step-time variance)."],
    function (c) {
      var d = arr(c.t.steps).map(function (x) { return isObj(x) ? num(x.durMs) : null; }).filter(function (x) { return x !== null; });
      if (d.length < 8) return NA("fewer than 8 timed steps.");
      var m = mean(d); if (m <= 0) return NA("step times are zero.");
      var cv = stdev(d) / m;
      return cv < 0.15 ? R("hit", "variation " + r2(cv) + " over " + d.length + " steps (limit 0.15)") : R("pass", "variation " + r2(cv) + " over " + d.length + " steps");
    });

  def("instantfirst", C2, "First interaction almost instantly", 0.25,
    ["Measures time from page load to the first click, key press or touch.",
     "People need a moment to look at a page, a script can act within milliseconds.",
     "A returning visitor or autofill can be fast, and a script can add a delay, so the weight is low.", "No platform documentation found in the sources we checked."],
    function (c) {
      var f = num(c.t.firstInteractionMs); if (f === null) return NA("no interaction was recorded.");
      return f < 400 ? R("hit", "first interaction after " + Math.round(f) + " ms") : R("pass", "first interaction after " + secs(f));
    });

  /* ===== Mouse, touch and keyboard ===== */
  var C3 = CATS[2];
  var P_MOUSE = "Prolific's bot authenticity checks (Feb 2026) are documented to use mouse movement and typing speed, and it admits extra false positives. Alchemer's reCAPTCHA action is documented to use cursor movement and clicks. Others: not confirmed in public documentation we checked.";

  def("synthetic", C3, "Script-generated events", 0.9,
    ["Counts click, input, change, key and pointer events whose isTrusted flag is false.",
     "Browsers mark events from real input devices as trusted, events created by page scripts are untrusted, so any of them means code drove the page.",
     "A browser extension (password manager, autofill) can dispatch untrusted events, and automation that uses real input channels produces trusted events, so a clean result proves little.", P_MOUSE],
    function (c) {
      var ev = c.t.events; if (!isObj(ev) || num(ev.untrusted) === null) return NA("event counts were not recorded.");
      if (ev.untrusted > 0) {
        var ty = isObj(ev.untrustedTypes) ? Object.keys(ev.untrustedTypes).map(function (k) { return k + " " + ev.untrustedTypes[k]; }).join(", ") : "";
        return R("hit", ev.untrusted + " untrusted vs " + (num(ev.trusted) || 0) + " trusted" + (ty ? " (" + ty + ")" : ""));
      }
      return R("pass", "0 untrusted vs " + (num(ev.trusted) || 0) + " trusted events");
    });

  def("nopointer", C3, "Clicks without any mouse movement", 0.5,
    ["Looks for sessions with at least 5 clicks but almost no pointer movement, no touches and little Tab key use.",
     "A mouse user moves the pointer between clicks, scripts can click elements directly with no movement.",
     "Keyboard and assistive-technology users, and touch devices, move differently, which is why touches and Tab use are excluded.", P_MOUSE],
    function (c) {
      var p = c.t.pointer, k = c.t.keys; if (!isObj(p)) return NA("pointer data not recorded.");
      var clicks = num(p.clicks) || 0, touches = num(p.touches) || 0, down = isObj(k) ? (num(k.down) || 0) : 0, tab = isObj(k) ? (num(k.tab) || 0) : 0, moves = num(p.moves) || 0;
      if (!(clicks + touches >= 5 || down >= 5)) return NA("fewer than 5 clicks/touches and fewer than 5 key presses.");
      if (moves < 5 && touches === 0 && tab < 5 && clicks >= 5) return R("hit", clicks + " clicks, " + moves + " pointer moves, " + tab + " Tab presses");
      return R("pass", clicks + " clicks, " + moves + " pointer moves, " + touches + " touches, " + tab + " Tab presses");
    });

  def("teleport", C3, "Clicks appear without a pointer path", 0.55,
    ["Counts clicks that start with no preceding pointer movement and compares them with total clicks.",
     "A mouse pointer travels to its target, a script can click at a position without any path.",
     "Touch screens, keyboard activation and assistive tools also give clicks without movement, which is why this needs at least 5 clicks and ignores touch input.", P_MOUSE],
    function (c) {
      var p = c.t.pointer; if (!isObj(p) || (num(p.clicks) || 0) < 5) return NA("fewer than 5 mouse clicks.");
      var ratio = (num(p.teleports) || 0) / p.clicks;
      return ratio >= 0.6 ? R("hit", p.teleports + " of " + p.clicks + " clicks with no path (" + Math.round(ratio * 100) + "%)") : R("pass", p.teleports + " of " + p.clicks + " clicks with no path (" + Math.round(ratio * 100) + "%)");
    });

  def("deadcenter", C3, "Clicks land exactly on the centre of buttons", 0.5,
    ["Measures how often clicks land within 1.5 pixels of the exact centre of the element clicked.",
     "People click anywhere on a target, scripts that aim at an element often click its exact centre.",
     "Keyboard-triggered clicks are reported at the centre too, and a script can add random offsets, so it needs at least 5 eligible clicks.", P_MOUSE],
    function (c) {
      var p = c.t.pointer; if (!isObj(p) || (num(p.eligible) || 0) < 5) return NA("fewer than 5 clicks on large enough targets.");
      var ratio = (num(p.deadCenter) || 0) / p.eligible;
      return ratio >= 0.7 ? R("hit", p.deadCenter + " of " + p.eligible + " clicks at the exact centre (" + Math.round(ratio * 100) + "%)") : R("pass", p.deadCenter + " of " + p.eligible + " clicks at the exact centre (" + Math.round(ratio * 100) + "%)");
    });

  def("straightmouse", C3, "Perfectly straight pointer paths", 0.5,
    ["For each pointer path of 8 or more points covering at least 80 pixels, compares the path length with the straight-line distance.",
     "Human hands curve and wobble, a ratio below 1.03 means almost perfectly straight, as generated movement often is.",
     "Short deliberate drags, trackpads and some assistive devices can be straight, and a tool can add curves, so it needs at least 4 paths.", P_MOUSE],
    function (c) {
      var s = arr(c.t.pointer && c.t.pointer.straightSegs).map(num).filter(function (x) { return x !== null; });
      if (s.length < 4) return NA("fewer than 4 long pointer paths.");
      var n = s.filter(function (x) { return x < 1.03; }).length, share = n / s.length;
      return share >= 0.7 ? R("hit", n + " of " + s.length + " paths nearly straight (" + Math.round(share * 100) + "%)") : R("pass", n + " of " + s.length + " paths nearly straight (" + Math.round(share * 100) + "%)");
    });

  def("cadence", C3, "Machine-like typing rhythm", 0.7,
    ["Looks at the gaps between key presses inside the same field, needing at least 15 gaps, and flags a very even rhythm (standard deviation under 12 ms) or an inhumanly fast one (average under 25 ms).",
     "People type with irregular gaps, scripts either send keys at a fixed interval or all at once.",
     "Auto-repeat, voice input, input-method editors and assistive tech can change rhythm, and a script can add random pauses, so it is not proof.", P_MOUSE],
    function (c) {
      var iv = arr(c.t.keys && c.t.keys.intervals).map(num).filter(function (x) { return x !== null; });
      if (iv.length < 15) return NA("fewer than 15 typing gaps recorded (" + iv.length + ").");
      var m = mean(iv), sd = stdev(iv);
      return (sd < 12 || m < 25) ? R("hit", iv.length + " gaps, mean " + r1(m) + " ms, spread " + r1(sd) + " ms") : R("pass", iv.length + " gaps, mean " + r1(m) + " ms, spread " + r1(sd) + " ms");
    });

  def("nokeys", C3, "Written answer with no typing recorded", 0.6,
    ["Checks whether a text answer of 15 or more characters appeared in a box with no key presses or typed input recorded, and no paste events at all.",
     "Text normally arrives by typing or pasting, text that appears without either was likely set directly by a script.",
     "Voice dictation, some autofill and some mobile keyboards produce input without key events, so a real person can occasionally match.", P_MOUSE],
    function (c) {
      var k = c.t.keys, ty = c.t.typed, pa = c.t.paste; if (!isObj(k) && !isObj(ty)) return NA("keyboard data was not recorded.");
      var fields = ["like", "improve", "extra"].filter(function (n) { return str(c.a[n]).length >= 15; });
      if (!fields.length) return NA("no open-text answer of 15 or more characters.");
      var pasteCount = isObj(pa) ? (num(pa.count) || 0) : 0, bad = [];
      fields.forEach(function (n) {
        var kd = isObj(k) && isObj(k.perField) ? (num(k.perField[n]) || 0) : 0, td = isObj(ty) ? (num(ty[n]) || 0) : 0;
        if (kd === 0 && td === 0 && pasteCount === 0) bad.push(n);
      });
      return bad.length ? R("hit", "text present but no keystrokes or paste for: " + bad.join(", ")) : R("pass", fields.length + " text answer(s) with typing or paste recorded");
    });

  def("paste", C3, "Written answers mostly pasted", 0.15,
    ["Compares characters pasted with the length of the two main written answers (needs 60 or more characters in total).",
     "Pasted text can come from a script or an AI tool, whereas people usually type short feedback.",
     "Pasting from notes or another document is perfectly normal, so the weight is very low.", "Prolific's LLM authenticity check is documented to look at copy-paste and tab-switching. Other platforms: not confirmed in public documentation we checked."],
    function (c) {
      var pa = c.t.paste; if (!isObj(pa)) return NA("paste data not recorded.");
      var total = str(c.a.like).length + str(c.a.improve).length;
      if (total < 60) return NA("under 60 characters in the two written answers.");
      var ch = num(pa.chars) || 0;
      return ch >= 0.8 * total ? R("hit", ch + " of " + total + " characters pasted") : R("pass", ch + " of " + total + " characters pasted");
    });

  def("scroll", C3, "Page needed scrolling but nothing scrolled", 0.15,
    ["Checks whether any step was taller than the window while the session recorded no scroll, wheel or touch-move events.",
     "A person on a small screen has to scroll to reach lower fields, a script can reach them without scrolling.",
     "Keyboard users, zoomed-out pages and automatic scroll-into-view when tabbing can avoid scroll events, so the weight is very low.", "No platform documentation found in the sources we checked."],
    function (c) {
      var t = c.t; if (!Array.isArray(t.steps)) return NA("step data not recorded.");
      if (!t.steps.some(function (s) { return isObj(s) && s.overflow === true; })) return NA("no step was taller than the window.");
      var n = (num(t.scrolls) || 0) + (num(t.wheels) || 0) + (num(t.touchMoves) || 0);
      return n === 0 ? R("hit", "overflowing step but 0 scroll, wheel or touch-move events") : R("pass", n + " scroll-type events recorded");
    });

  /* ===== Form behaviour ===== */
  var C4 = CATS[3];
  var P_HONEY = "SurveyMonkey's bot-test write-up mentions honeypots as a defence, and Qualtrics community users describe hidden or trap questions (community practice, not a core feature). University guidance also recommends honeypots. Other platforms: native honeypot not confirmed in public documentation we checked.";
  var P_CAPTCHA = "CAPTCHA or invisible risk scoring is documented for Typeform (invisible reCAPTCHA), Jotform (hCaptcha, reCAPTCHA or JotCAPTCHA), Alchemer (reCAPTCHA action), Formstack (reCAPTCHA on paid accounts) and Qualtrics (Q_RecaptchaScore). Google Forms has no native CAPTCHA per third-party sources. Microsoft Forms: nothing found. Those are server-verified, this demo's picture check is front-end only.";

  def("honeypot", C4, "Hidden trap field was filled in", 0.95,
    ["Checks two fields that are hidden from people (an off-screen text box and a hidden checkbox) and flags any value in them.",
     "A person never sees them, but a script that fills every field it finds will fill them.",
     "Password managers and some autofill tools can fill hidden fields, and a script that reads the page styles can skip them.", P_HONEY],
    function (c) {
      if (!isObj(c.answers)) return NA("no answers were provided.");
      var a = c.a, hits = [];
      if (str(a.company_website)) hits.push("company_website");
      if (a.newsletter_optin_alt === true || a.newsletter_optin_alt === "true") hits.push("newsletter_optin_alt");
      return hits.length ? R("hit", "hidden field(s) filled: " + hits.join(", ")) : R("pass", "both hidden fields empty");
    });

  def("nofocus", C4, "Fields filled without ever being focused", 0.8,
    ["Checks that every text, email, number and written-answer field that has a value was focused at some point.",
     "A person has to click or tab into a field to fill it, a script can set the value directly.",
     "Browser autofill and some assistive tools can fill fields without a focus event we can see, and a script can focus fields first.", "No platform documentation found in the sources we checked."],
    function (c) {
      if (!isObj(c.answers)) return NA("no answers were provided.");
      if (!Array.isArray(c.t.focused)) return NA("focus events were not recorded.");
      var filled = ["name", "email", "members", "like", "improve"].filter(function (n) { return str(c.a[n]) !== ""; });
      if (!filled.length) return NA("none of the text fields have a value.");
      var miss = filled.filter(function (n) { return c.t.focused.indexOf(n) < 0; });
      return miss.length ? R("hit", "filled but never focused: " + miss.join(", ")) : R("pass", "all " + filled.length + " filled fields were focused");
    });

  def("captchaquick", C4, "Picture check solved first try with almost no typing", 0.8,
    ["Looks at a picture check solved on the first attempt with fewer than 4 key presses in the answer box and no pasting.",
     "The code has 6 characters, so typing it needs at least 6 key presses, a correct answer with fewer means it was inserted or read by software.",
     "Autofill or pasting can fill the box, and a script can send key events, so this can be bypassed. This picture check is front-end only, a real service verifies on a server.", P_CAPTCHA],
    function (c) {
      var cp = c.t.captcha; if (!isObj(cp) || !(num(cp.attempts) > 0)) return NA("no picture-check attempts were recorded.");
      if (num(cp.solvedMs) === null) return NA("the picture check was never solved.");
      var kd = num(cp.keydownsInField) || 0, pc = isObj(c.t.paste) ? (num(c.t.paste.count) || 0) : 0;
      return ((num(cp.fails) || 0) === 0 && kd < 4 && pc === 0) ? R("hit", "solved first try with " + kd + " key presses, " + pc + " pastes") : R("pass", (num(cp.fails) || 0) + " failed attempt(s), " + kd + " key presses in the answer box");
    });

  def("captchafast", C4, "Picture check solved implausibly fast", 0.6,
    ["Measures time from the picture being drawn to the correct answer.",
     "Reading six distorted characters and typing them takes a person several seconds, under 1.5 seconds is faster than most can manage.",
     "A returning user who remembers the code cannot, but a very fast typist on a clear picture might get close, and a script can wait.", P_CAPTCHA],
    function (c) {
      var cp = c.t.captcha; if (!isObj(cp) || num(cp.solvedMs) === null) return NA("the picture check was not solved or not recorded.");
      return cp.solvedMs < 1500 ? R("hit", "solved in " + secs(cp.solvedMs)) : R("pass", "solved in " + secs(cp.solvedMs));
    });

  def("captchafails", C4, "Many failed picture-check attempts", 0.4,
    ["Counts wrong answers on the picture check.",
     "Bots that guess or use weak character recognition often fail several times, though some people also do.",
     "The pictures are deliberately distorted and hard for some people, including those with low vision, so failing is common for honest visitors.", P_CAPTCHA],
    function (c) {
      var cp = c.t.captcha; if (!isObj(cp) || num(cp.attempts) === null) return NA("picture-check data not recorded.");
      if (!(cp.attempts > 0)) return NA("no picture-check attempts.");
      var f = num(cp.fails) || 0;
      return f >= 3 ? R("hit", f + " failed attempts out of " + cp.attempts) : R("pass", f + " failed attempt(s) out of " + cp.attempts);
    });

  /* ===== Answer quality ===== */
  var C5 = CATS[4];
  var P_PATTERN = "SurveyMonkey and Qualtrics document screens for straightlining and speeding in their Response Quality tools, and Alchemer's data cleaning screens patterned answers. Others: not confirmed in public documentation we checked.";

  def("straightline", C5, "Same rating for every rating question", 0.5,
    ["Checks whether the five rating statements all got the same value.",
     "People rarely agree with a statement and its opposite, giving the same rating everywhere often means the respondent did not read.",
     "Some honest respondents hold uniformly strong views, but note one of the five statements is worded in reverse.", P_PATTERN],
    function (c) {
      var v = ["g1", "g2", "g3", "g4", "g5"].map(function (k) { return str(c.a[k]); });
      if (v.some(function (x) { return x === ""; })) return NA("rating answers incomplete.");
      var same = v.every(function (x) { return x === v[0]; });
      return same ? R("hit", "all five ratings = " + v[0]) : R("pass", "ratings: " + v.join(", "));
    });

  def("contradiction", C5, "Contradictory ratings", 0.5,
    ["Compares \"easy to use\" with the reverse-worded \"difficult to use\", flagging a gap of 3 or more once the second is flipped.",
     "Strongly agreeing with both statements contradicts itself, a sign of random or script-chosen answers.",
     "A person might misread the reverse wording, or mean different things by each, and a script that picks consistent values will pass.", "Not tied to a specific platform in the sources we checked (university guidance recommends logic checks in general)."],
    function (c) {
      var g1 = num(c.a.g1), g4 = num(c.a.g4); if (g1 === null || g4 === null) return NA("g1 or g4 missing.");
      var gap = Math.abs(g1 - (6 - g4));
      return gap >= 3 ? R("hit", "easy = " + g1 + ", difficult = " + g4 + " (gap " + gap + ")") : R("pass", "easy = " + g1 + ", difficult = " + g4 + " (gap " + gap + ")");
    });

  def("attention", C5, "Instructed-response question answered wrongly", 0.6,
    ["Checks that the question that said to select Neutral was answered with Neutral.",
     "Anyone reading follows the instruction, wrong answers suggest the question was skipped or answered at random.",
     "Real people miss it sometimes, and one simple check is weak on its own as Prolific notes, and a script that reads the question will pass.", "Prolific advises researchers to add their own attention and comprehension checks rather than rely on one. Other platforms: not confirmed in public documentation we checked."],
    function (c) {
      var v = str(c.a.attention); if (v === "") return NA("attention question not answered.");
      return v !== "3" ? R("hit", "chose " + v + " instead of 3 (Neutral)") : R("pass", "chose 3 (Neutral) as instructed");
    });

  def("sizeconsistency", C5, "Member count does not match chosen gym size", 0.5,
    ["Compares the gym size option with the member number typed, allowing 25 percent slack outside the range.",
     "Someone who knows their gym gives numbers that agree, random answers often do not.",
     "People round or estimate, or count members differently, and a script can choose matching values.", "No platform documentation found in the sources we checked."],
    function (c) {
      var sz = optionIndex("gym_size", c.a.gym_size), m = num(c.a.members);
      if (sz === null || m === null) return NA("gym size or member count missing.");
      var r = SIZE_RANGE[GROUPS.gym_size[sz]], bad = false;
      if (m < r[0] && r[0] > 0 && (r[0] - m) / r[0] > 0.25) bad = true;
      if (r[1] !== Infinity && m > r[1] && (m - r[1]) / r[1] > 0.25) bad = true;
      return bad ? R("hit", "'" + GROUPS.gym_size[sz] + "' but " + m + " members") : R("pass", "'" + GROUPS.gym_size[sz] + "' and " + m + " members");
    });

  def("yearsconsistency", C5, "Start year and years of use disagree", 0.45,
    ["Compares the year they started with the number of years they say they have used the software.",
     "The two answers describe the same fact, a gap of more than one year means they were not answered together.",
     "People forget start dates or use the product on and off, and a script can choose consistent values.", "No platform documentation found in the sources we checked."],
    function (c) {
      var sy = num(c.a.start_year), yu = num(c.a.years_used), cy = num(c.meta.currentYear);
      if (sy === null || yu === null || cy === null) return NA("start year or years used missing.");
      var diff = Math.abs((cy - sy) - yu);
      return diff > 1 ? R("hit", cy + " - " + sy + " = " + (cy - sy) + " years, but years used = " + yu) : R("pass", (cy - sy) + " years from start year, years used = " + yu);
    });

  def("samepos", C5, "Same option position chosen everywhere", 0.35,
    ["Maps each choice question (role, support, gym size, frequency, locations, price, renew) to its option position and checks whether all are first or all are last.",
     "Always picking the first or the last item is a common shortcut for scripts and for people clicking through.",
     "Some options are naturally first or last, and the lists have different lengths, so it needs at least 6 answered groups.", P_PATTERN],
    function (c) {
      var idx = [], last = [], g;
      for (g in GROUPS) { var i = optionIndex(g, c.a[g]); if (i !== null) { idx.push(i); last.push(i === GROUPS[g].length - 1); } }
      if (idx.length < 6) return NA("fewer than 6 recognised choice answers (" + idx.length + ").");
      var allFirst = idx.every(function (x) { return x === 0; }), allLast = last.every(Boolean);
      return (allFirst || allLast) ? R("hit", "all " + idx.length + " choice answers are the " + (allFirst ? "first" : "last") + " option") : R("pass", idx.length + " choice answers at positions " + idx.join(", "));
    });

  def("gibberish", C5, "Written answer looks like gibberish", 0.7,
    ["Tests the two main written answers for odd vowel ratio, long runs of consonants, repeated characters, keyboard runs (like asdf) and very low variety of letters.",
     "Random key-mashing or fill-in text from a script does not look like language.",
     "Names, acronyms, other languages, typos and very short text can trigger the rules, and generated text that is real language will pass.", "Qualtrics Response Quality and Alchemer's data cleaning are documented to screen gibberish answers. Others: not confirmed in public documentation we checked."],
    function (c) {
      var res = [];
      ["like", "improve"].forEach(function (n) {
        var t = str(c.a[n]); if (t.length < 12) return;
        var f = gibberishFlags(t); if (isGibberish(f)) res.push(n + " (" + f.join(", ") + ")");
      });
      var any = ["like", "improve"].some(function (n) { return str(c.a[n]).length >= 12; });
      if (!any) return NA("no written answer of 12 or more characters.");
      return res.length ? R("hit", res.join("; ")) : R("pass", "no gibberish pattern in written answers");
    });

  def("duplicatetext", C5, "Both written answers are nearly identical", 0.5,
    ["Compares the words of the \"like\" and \"improve\" answers (word overlap of 80 percent or more).",
     "The two boxes ask for opposite things, so near-identical text suggests copying or generated filler.",
     "Short answers like \"it is fine\" can overlap, so each needs at least 4 words, and a script can vary the text.", "Duplicate open-text detection across respondents is described in general guidance, a single-respondent comparison is not confirmed in the sources we checked."],
    function (c) {
      var a = wordsOf(c.a.like), b = wordsOf(c.a.improve);
      if (a.length < 4 || b.length < 4) return NA("one of the two answers has fewer than 4 words.");
      var j = jaccard(a, b);
      return j >= 0.8 ? R("hit", "word overlap " + Math.round(j * 100) + "%") : R("pass", "word overlap " + Math.round(j * 100) + "%");
    });

  def("llmstyle", C5, "Written answers read like generated text", 0.55,
    ["Looks for chatbot phrases (such as \"as an AI language model\"), over-used marketing words, markdown bullets or bold marks, and repeated em dashes, and scores them.",
     "Text from AI tools often contains these patterns, so several together can suggest the answer was generated.",
     "Telling written text apart by its origin is unreliable, many honest writers use these words and non-native speakers or editors get flagged, and generated text can be edited to avoid them.", "Prolific has an LLM authenticity check for free text (May 2025). Other platforms: not confirmed in public documentation we checked."],
    function (c) {
      var t = [c.a.like, c.a.improve, c.a.extra].map(str).join("\n").trim();
      if (t.length < 40) return NA("under 40 characters of written text.");
      var low = t.toLowerCase(), i, pts = 0, parts = [];
      for (i = 0; i < HARD_LLM.length; i++) if (HARD_LLM[i].test(t)) return R("hit", "chatbot phrase found: \"" + (t.match(HARD_LLM[i])[0]) + "\"", 0.9);
      var soft = SOFT_LLM.filter(function (w) { return low.indexOf(w) >= 0; });
      pts += soft.length; if (soft.length) parts.push(soft.length + " stock word(s): " + soft.join(", "));
      if (/^\s*([-*•]|\d+\.)\s+\S/m.test(t) || t.indexOf("**") >= 0) { pts += 2; parts.push("markdown bullets or bold (2)"); }
      var dashes = (t.match(/—/g) || []).length;
      if (dashes >= 2) { pts += 1; parts.push(dashes + " em dashes (1)"); }
      return pts >= 3 ? R("hit", pts + " points: " + parts.join("; "), 0.55) : R("pass", pts + " style points (needs 3)" + (parts.length ? ": " + parts.join("; ") : ""));
    });

  def("emailrandom", C5, "Disposable or random-looking email", 0.25,
    ["Checks the email domain against a short list of disposable-mail services and the local part for random-looking strings (many digits or very high letter variety). Disposable domains score 0.5, random-looking names 0.25.",
     "Throwaway addresses and machine-generated names are common in automated sign-ups.",
     "Real people use disposable addresses for privacy and some real names look random, and a script can use any address. The disposable list is short and incomplete.", NONE],
    function (c) {
      var e = str(c.a.email).toLowerCase(); if (!e) return NA("no email entered.");
      var at = e.lastIndexOf("@"); if (at < 1) return NA("email has no @ to analyse.");
      var local = e.slice(0, at), dom = e.slice(at + 1);
      for (var i = 0; i < DISPOSABLE.length; i++) if (dom.indexOf(DISPOSABLE[i]) >= 0) return R("hit", "disposable domain: " + dom, 0.5);
      var alnum = local.replace(/[^a-z0-9]/g, ""), digits = (alnum.match(/[0-9]/g) || []).length;
      var digitRatio = alnum.length ? digits / alnum.length : 0, vowels = (alnum.match(/[aeiou]/g) || []).length, vr = alnum.length ? vowels / alnum.length : 0;
      var uniq = {}; alnum.split("").forEach(function (ch) { uniq[ch] = 1; });
      var variety = alnum.length ? Object.keys(uniq).length / alnum.length : 0;
      var rand = (alnum.length >= 10 && digitRatio > 0.4) || (alnum.length >= 12 && /^[a-z0-9]+$/.test(local) && entropy(alnum) >= 3.4 && variety >= 0.75 && vr < 0.3);
      return rand ? R("hit", "random-looking local part (" + alnum.length + " chars, " + Math.round(digitRatio * 100) + "% digits)", 0.25) : R("pass", "domain " + dom + " is not on the disposable list, local part looks ordinary");
    });

  def("placeholdername", C5, "Placeholder-style name", 0.2,
    ["Flags names shorter than 2 characters, names containing digits and common placeholders such as test, asdf, foo, bar or John Doe.",
     "Scripts and testers often type placeholder values into name fields.",
     "Some real names are short or unusual, people avoid giving real names for privacy, and a script can use realistic names.", NONE],
    function (c) {
      var n = str(c.a.name); if (!n) return NA("no name entered.");
      var bad = n.length < 2 || /[0-9]/.test(n) || /^(test(ing|er|user)?|asdf+g*|qwerty|foo(bar)?|bar|john doe|jane doe|abc+|x{2,}|name|user|aaa+)(\s.*)?$/i.test(n) || /^(foo|bar|test)\b/i.test(n);
      return bad ? R("hit", "name looks like a placeholder: \"" + n.slice(0, 30) + "\"") : R("pass", "name looks ordinary");
    });

  /* ===== Repeats ===== */
  var C6 = CATS[5];
  def("repeat", C6, "Repeat submissions from this browser", 0.5,
    ["Reads this browser's local history of earlier completed submissions, flagging 2 or more in the last hour (0.5) or the same written text submitted before (0.6).",
     "Automated runs often submit many times in a short period or with the same text.",
     "This only sees one browser and a script or person can clear it, and people testing a form legitimately repeat it. Real systems check duplicate IP or device on a server.", "Google Forms offers one response per signed-in account (\"Limit to 1 response\"), and Qualtrics RelevantID adds a duplicate score and flag, both server-side. Browser-local history like this is not described in the sources we checked."],
    function (c) {
      if (!c.hist.ok) return NA("this browser's local storage is not available.");
      var now = c.now, recent = c.hist.list.filter(function (h) { return isObj(h) && num(h.t) !== null && now - h.t <= 3600000; }).length;
      var sameText = !!c.textHash && c.hist.list.some(function (h) { return isObj(h) && h.hash === c.textHash; });
      if (sameText) return R("hit", "same written text hash seen in an earlier submission; " + recent + " in the last hour", 0.6);
      if (recent >= 2) return R("hit", recent + " earlier submissions in the last hour", 0.5);
      return R("pass", c.hist.list.length + " earlier submission(s) stored, " + recent + " in the last hour");
    });

  /* ---------------- server-only list ---------------- */
  var SERVER_ONLY = [
    { name: "IP reputation and datacenter ranges", what: "Looks up the visitor's network address against lists of datacenter, proxy and previously abusive ranges.",
      why: "Automation usually runs from cloud servers, not home or mobile networks. A browser page cannot see its own public address reliably or hold such lists.",
      platforms: "Qualtrics RelevantID is documented as a fraud score and duplicate flag; its exact inputs are not itemised in the sources we checked. Others: not confirmed." },
    { name: "Duplicate IP or device across responses", what: "Compares address or device identifiers across all stored responses.",
      why: "One operator submitting many answers shows up as many responses from one place. Only a server sees all responses.",
      platforms: "Qualtrics RelevantID adds a duplicate score and flag. Google Forms can limit to one response per signed-in account. Others: not confirmed in public documentation we checked." },
    { name: "TLS and HTTP fingerprinting", what: "Examines how the connection is set up (handshake and header details) to tell real browsers from scripting libraries.",
      why: "Many HTTP libraries differ from real browsers at the network level, even when the page-level signals are faked. This needs access to the connection.",
      platforms: NONE },
    { name: "Server-side rate limiting", what: "Slows or blocks too many requests from one address or token in a short time.",
      why: "Cuts mass submission even if every browser-side check is passed. Cannot be enforced in the page.",
      platforms: "Standard practice; not tied to a specific vendor document in the sources we checked." },
    { name: "Signed time token and replay check", what: "The server stamps the page load with a signed token and checks its age and one-time use at submit.",
      why: "Makes the timing and one-submission rules enforceable, as a browser timer can be changed by the sender.",
      platforms: "Standard practice; not tied to a specific vendor document in the sources we checked." },
    { name: "Third-party risk score (reCAPTCHA v3, Turnstile, Qualtrics-style fraud score)", what: "A service returns a number for how likely a visitor is automated, which the server must verify.",
      why: "Combines signals and data a small form cannot hold. The token must be verified server-side to mean anything.",
      platforms: "Qualtrics adds Q_RecaptchaScore (0.5 or above likely human, below 0.5 likely bot; it does not block) and RelevantID Q_RelevantIDFraudScore (0 to 130). Typeform documents invisible reCAPTCHA. Alchemer documents a reCAPTCHA action. Turnstile: not confirmed in public documentation we checked." }
  ];

  /* ---------------- platform table ---------------- */
  var PLATFORM_TABLE = [
    { platform: "Google Forms", methods: "No native CAPTCHA according to third-party sources. Built-in controls are sign-in, \"Limit to 1 response\" and organisation-only restriction. A math-question workaround is common. Native honeypot: not confirmed.", sourceUrl: "https://forms.app/en/blog/prevent-spam-in-google-forms", verified: false },
    { platform: "Typeform", methods: "Invisible reCAPTCHA at form level, on paid plans (help pages disagree on which plan). Honeypot and timing checks: not confirmed.", sourceUrl: "https://typeform.com/help/a/secure-your-forms-with-google-re-captcha-protection-25059939542804", verified: true },
    { platform: "SurveyMonkey", methods: "Response Quality screens for fraud, bots, speeding and straightlining, on by default for Audience panel responses. Its bot test write-up mentions honeypots and speed throttling. Own CAPTCHA behaviour: not confirmed.", sourceUrl: "https://www.surveymonkey.com/learn/survey-best-practices/ai-survey-data-quality/", verified: true },
    { platform: "Qualtrics", methods: "Bot detection adds Q_RecaptchaScore (invisible reCAPTCHA, 0.5 or above likely human, does not block). RelevantID adds a fraud score (0 to 130) and duplicate flag. Response Quality screens speeding, straightlining and gibberish. Honeypot questions are community practice.", sourceUrl: "https://www.qualtrics.com/support/survey-platform/survey-module/survey-checker/fraud-detection/", verified: true },
    { platform: "Jotform", methods: "CAPTCHA element with hCaptcha (default), reCAPTCHA or JotCAPTCHA; availability may vary by plan. Turnstile and native honeypot: not confirmed.", sourceUrl: "https://www.jotform.com/help/205-how-to-add-a-captcha-field/", verified: true },
    { platform: "Microsoft Forms", methods: "No first-party bot-protection documentation found in the sources we checked.", sourceUrl: "", verified: false },
    { platform: "Alchemer", methods: "reCAPTCHA action (best on its own first page; uses cursor movement and clicks; not compatible with test responses). Data cleaning screens gibberish, patterned and fake answers. Honeypot: not confirmed.", sourceUrl: "https://help.alchemer.com/help/recaptcha-action", verified: true },
    { platform: "Formstack", methods: "Unspecified behind-the-scenes spam prevention on all forms, reCAPTCHA on paid accounts. Honeypot: not confirmed.", sourceUrl: "https://help.formstack.com/hc/articles/44592318777491", verified: true },
    { platform: "Prolific", methods: "50+ onboarding checks and ongoing checks, an LLM authenticity check for free text (copy-paste and tab-switching signals), and bot authenticity checks using mouse movement, typing speed and automated-environment signals. It says these add false positives and advises researchers to add their own attention checks.", sourceUrl: "https://www.prolific.com/resources/how-prolific-detects-bots-and-ai-in-online-research", verified: true }
  ];

  /* ---------------- history ---------------- */
  function readHistory() {
    try {
      if (typeof localStorage === "undefined" || !localStorage) return { ok: false, list: [] };
      var raw = localStorage.getItem(HISTORY_KEY), v = raw ? JSON.parse(raw) : [];
      return { ok: true, list: Array.isArray(v) ? v : [] };
    } catch (e) { return { ok: false, list: [] }; }
  }
  function writeHistory(list, entry) {
    try {
      if (typeof localStorage === "undefined" || !localStorage) return;
      var next = list.concat([entry]).slice(-50);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    } catch (e) { /* storage blocked: ignore */ }
  }

  /* ---------------- analyze ---------------- */
  function analyze(input) {
    var inp = isObj(input) ? input : {};
    var t = isObj(inp.telemetry) ? inp.telemetry : {};
    var answersGiven = isObj(inp.answers);
    var a = answersGiven ? inp.answers : {};
    var meta = isObj(inp.meta) ? inp.meta : {};
    if (num(meta.currentYear) === null) { try { meta = { currentYear: new Date().getFullYear() }; } catch (e) { meta = { currentYear: 2026 }; } }
    var now = 0; try { now = Date.now(); } catch (e2) { now = 0; }

    var text = [a.like, a.improve, a.extra].map(function (x) { return str(x).toLowerCase().replace(/\s+/g, " "); }).join("|");
    var textHash = text.replace(/\|/g, "").length >= 10 ? hashStr(text) : "";
    var hist = readHistory();
    var ctx = { t: t, a: a, answers: answersGiven ? inp.answers : null, env: isObj(t.env) ? t.env : null, meta: meta, now: now, hist: hist, textHash: textHash };

    var signals = D.map(function (d) {
      var r;
      try { r = d.fn(ctx); } catch (e) { r = NA("this check could not run (" + (e && e.message ? e.message : "error") + ")."); }
      if (!r || !r.state) r = NA("this check returned no result.");
      var w = r.state === "hit" && typeof r.weight === "number" ? r.weight : d.weight;
      return { id: d.id, category: d.category, name: d.name, weight: w, state: r.state, observed: String(r.observed || ""), what: d.what, why: d.why, limits: d.limits, platforms: d.platforms };
    });

    signals.sort(function (x, y) {
      var c = CATS.indexOf(x.category) - CATS.indexOf(y.category);
      return c !== 0 ? c : y.weight - x.weight;
    });

    var hit = 0, pass = 0, na = 0, keep = 1;
    signals.forEach(function (s) {
      if (s.state === "hit") { hit++; keep *= (1 - s.weight); }
      else if (s.state === "pass") pass++;
      else na++;
    });
    var score = Math.round(100 * (1 - keep));
    score = Math.max(0, Math.min(100, score));
    var verdict = score >= 60 ? "Likely automated" : score >= 30 ? "Suspicious" : "Likely human";

    var formula = "Score = 100 x (1 - product of (1 - weight) for every triggered signal). Each triggered signal removes its weight share of the remaining \"human\" benefit of the doubt, so several weak hints add up gradually and a single strong one (like 0.9) alone gives about 90. Here " + hit + " of " + (hit + pass) + " checked signals triggered, giving " + score + ". " + na + " signal(s) had too little data and are not counted. Under 30 is Likely human, 30 to 59 Suspicious, 60 and above Likely automated.";

    if (hist.ok) writeHistory(hist.list, { t: now, hash: textHash });

    return {
      score: score, verdict: verdict,
      counts: { checked: hit + pass, hit: hit, pass: pass, na: na, serverOnly: SERVER_ONLY.length },
      signals: signals,
      serverOnly: SERVER_ONLY.map(function (s) { return { name: s.name, what: s.what, why: s.why, platforms: s.platforms }; }),
      formula: formula
    };
  }

  return { analyze: analyze, platformTable: PLATFORM_TABLE };
})();
