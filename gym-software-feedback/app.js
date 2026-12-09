/*
 * app.js: Liftlane feedback form (step logic).
 * Global: App (small, for debugging only; nothing else depends on it).
 * Uses: Tracker.stepEnter(i,{words,overflow}), Tracker.stepLeave(i), Tracker.captchaShown(),
 *       Tracker.captchaAttempt(ok), await Tracker.snapshot(),
 *       Detector.analyze({telemetry, answers, meta:{currentYear}}), Result.render(container, report, {onRestart, onDownload}).
 * The form never reveals detection; the report only appears on the result page.
 * Radio values: gym_size uses solo|small|medium|large; every other choice uses its visible label text.
 * No network, no eval, all user text is placed with textContent / value only.
 */
(function () {
  "use strict";

  var TOTAL = 10;
  var CAPTCHA_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  var currentYear = new Date().getFullYear();

  // ---------- tiny DOM helpers ----------
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === false || v === null || v === undefined) return;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = v;
        else if (k === "value") node.value = v;
        else if (k === "checked") node.checked = !!v;
        else node.setAttribute(k, v === true ? "" : String(v));
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined) continue;
      node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return node;
  }

  function errP(name) { return el("p", { class: "err", id: "err-" + name, role: "alert" }); }

  function lblText(text, required) {
    var frag = document.createDocumentFragment();
    frag.appendChild(document.createTextNode(text));
    if (required) frag.appendChild(el("span", { class: "req", "aria-hidden": "true", text: "*" }));
    return frag;
  }

  // Single control with a label.
  function field(name, labelText, control, required, hint) {
    var wrap = el("div", { class: "field", "data-field": name });
    var lab = el("label", { class: "lbl", for: control.id }, lblText(labelText, required));
    wrap.appendChild(lab);
    wrap.appendChild(control);
    if (hint) wrap.appendChild(el("div", { class: "note", text: hint }));
    wrap.appendChild(errP(name));
    control.setAttribute("aria-describedby", "err-" + name);
    return wrap;
  }

  function textInput(name, type, extra) {
    var attrs = { type: type, id: "f-" + name, name: name };
    if (extra) Object.keys(extra).forEach(function (k) { attrs[k] = extra[k]; });
    return el("input", attrs);
  }

  function selectBox(name, placeholder, options) {
    var s = el("select", { id: "f-" + name, name: name });
    if (placeholder) s.appendChild(el("option", { value: "", text: placeholder }));
    options.forEach(function (o) {
      var opt = typeof o === "string" ? { value: o, label: o } : o;
      s.appendChild(el("option", { value: opt.value, text: opt.label }));
    });
    return s;
  }

  // Group of radios or checkboxes inside a fieldset with legend.
  function choiceGroup(kind, name, legend, options, opts) {
    opts = opts || {};
    var fs = el("fieldset", { class: "field", "data-field": name });
    fs.appendChild(el("legend", { class: "lbl" }, lblText(legend, opts.required)));
    var box = el("div", { class: "opts" + (opts.row ? " row" : "") });
    options.forEach(function (o, idx) {
      var opt = typeof o === "string" ? { value: o, label: o } : o;
      var id = "f-" + name + "-" + idx;
      box.appendChild(el("label", { class: "opt", for: id },
        el("input", { type: kind, id: id, name: name, value: opt.value }),
        el("span", { text: opt.label })));
    });
    fs.appendChild(box);
    fs.appendChild(errP(name));
    return fs;
  }

  function radios(name, legend, options, opts) { return choiceGroup("radio", name, legend, options, opts); }
  function checks(name, legend, options, opts) { return choiceGroup("checkbox", name, legend, options, opts); }

  // ---------- state ----------
  var form, stepsRoot, backBtn, nextBtn, stepLabel, stepName, barFill, bar;
  var sections = [];
  var current = -1;
  var captchaCode = "";
  var captchaSolved = false;
  var captchaDrawn = false;
  var submitting = false;

  var STEP_TITLES = [
    "About you", "Human check", "Your gym", "Your usage", "Ratings",
    "Satisfaction", "What you like", "What to improve", "Pricing and support", "Finish"
  ];

  // ---------- step builders ----------
  function stepSection(i, intro) {
    var s = el("section", { class: "step", "data-step": i, "aria-labelledby": "h-" + i, hidden: true });
    s.appendChild(el("h2", { id: "h-" + i, text: STEP_TITLES[i] }));
    if (intro) s.appendChild(el("p", { class: "step-hint", text: intro }));
    return s;
  }

  function build1() {
    var s = stepSection(0, "A few details so we know who is answering.");
    s.appendChild(field("name", "Your name", textInput("name", "text", { autocomplete: "name" }), true));
    s.appendChild(field("email", "Work email", textInput("email", "email", { autocomplete: "email", inputmode: "email" }), true));
    s.appendChild(field("role", "Your role", selectBox("role", "Choose one", ["Owner", "Manager", "Trainer", "Front desk", "Other"]), true));
    // Honeypots: moved off-screen with CSS, skipped by keyboard, hidden from assistive tech.
    var hp1 = el("div", { class: "hp", "aria-hidden": "true" },
      el("label", { for: "f-company_website", text: "Leave this field empty" }),
      el("input", { type: "text", id: "f-company_website", name: "company_website", tabindex: "-1", autocomplete: "off" }));
    var hp2 = el("div", { class: "hp-clip", "aria-hidden": "true" },
      el("label", { for: "f-newsletter_optin_alt", text: "Sign me up for partner offers" }),
      el("input", { type: "checkbox", id: "f-newsletter_optin_alt", name: "newsletter_optin_alt", tabindex: "-1", autocomplete: "off" }));
    s.appendChild(hp1);
    s.appendChild(hp2);
    return s;
  }

  function build2() {
    var s = stepSection(1, "Please type the characters you see in the picture.");
    var canvas = el("canvas", { id: "cap-canvas", width: "220", height: "70", role: "img", "aria-label": "Picture with 6 distorted characters" });
    var newBtn = el("button", { type: "button", class: "btn", id: "cap-new", text: "New picture" });
    s.appendChild(el("div", { class: "cap-row" }, canvas, newBtn));
    var input = textInput("captcha", "text", { maxlength: "6", autocomplete: "off", autocapitalize: "characters", spellcheck: "false" });
    s.appendChild(field("captcha", "Characters in the picture", input, true));
    s.appendChild(el("p", { class: "note", text: "Front-end only demo. Letters and digits only; no I, O, 0 or 1." }));
    newBtn.addEventListener("click", function () { drawCaptcha(); });
    return s;
  }

  function build3() {
    var s = stepSection(2, "Tell us about the gym you run or work in.");
    s.appendChild(radios("gym_size", "Gym size", [
      { value: "solo", label: "Solo trainer, up to 30 members" },
      { value: "small", label: "31 to 300" },
      { value: "medium", label: "301 to 1,500" },
      { value: "large", label: "More than 1,500" }
    ], { required: true }));
    s.appendChild(field("members", "Active members (approximate number)", textInput("members", "number", { min: "0", step: "1", inputmode: "numeric" }), true));
    s.appendChild(radios("locations", "Locations", ["1", "2-5", "6+"], { required: true, row: true }));
    s.appendChild(checks("modules", "Modules you use", ["Class booking", "Memberships", "Billing", "Access control", "Reports", "Mobile app"]));
    return s;
  }

  function build4() {
    var s = stepSection(3, "How long and how often you use Liftlane.");
    var years = [];
    for (var y = currentYear; y >= 2012; y--) years.push(String(y));
    s.appendChild(field("start_year", "Year you started using Liftlane", selectBox("start_year", "Choose a year", years), true));
    var used = [{ value: "0", label: "Less than 1 year" }];
    for (var n = 1; n <= 10; n++) used.push({ value: String(n), label: n === 1 ? "1 year" : n + " years" });
    s.appendChild(field("years_used", "Years used in total", selectBox("years_used", "Choose one", used), true));
    s.appendChild(radios("frequency", "How often do you use it?", ["Daily", "Weekly", "Monthly", "Rarely"], { required: true, row: true }));
    s.appendChild(field("device", "Main device (optional)", selectBox("device", "Choose one", ["Desktop", "Tablet", "Phone"]), false));
    return s;
  }

  function build5() {
    var s = stepSection(4, "1 means strongly disagree, 5 means strongly agree.");
    var items = [
      ["g1", "Liftlane is easy to use"],
      ["g2", "Class booking works reliably"],
      ["g3", "Billing is accurate"],
      ["g4", "Liftlane is difficult to use"],
      ["g5", "Support is helpful"]
    ];
    items.forEach(function (it) {
      var fs = el("fieldset", { class: "field grid-row", "data-field": it[0] });
      fs.appendChild(el("legend", { class: "lbl" }, lblText(it[1], true)));
      var sc = el("div", { class: "scale" });
      for (var v = 1; v <= 5; v++) {
        var id = "f-" + it[0] + "-" + v;
        sc.appendChild(el("label", { for: id },
          el("input", { type: "radio", id: id, name: it[0], value: String(v) }),
          el("span", { text: String(v) })));
      }
      fs.appendChild(sc);
      fs.appendChild(el("div", { class: "scale-ends" }, el("span", { text: "Strongly disagree" }), el("span", { text: "Strongly agree" })));
      fs.appendChild(errP(it[0]));
      s.appendChild(fs);
    });
    return s;
  }

  function build6() {
    var s = stepSection(5, "A few quick ratings.");
    s.appendChild(radios("attention", "To show you are reading, select Neutral for this question", [
      { value: "1", label: "Strongly disagree" },
      { value: "2", label: "Disagree" },
      { value: "3", label: "Neutral" },
      { value: "4", label: "Agree" },
      { value: "5", label: "Strongly agree" }
    ], { required: true }));
    var out = el("output", { id: "sat-out", for: "f-satisfaction", text: "5" });
    var range = el("input", { type: "range", id: "f-satisfaction", name: "satisfaction", min: "0", max: "10", step: "1", value: "5" });
    range.addEventListener("input", function () { out.textContent = range.value; });
    var sw = el("div", { class: "field", "data-field": "satisfaction" },
      el("label", { class: "lbl", for: "f-satisfaction", text: "Overall satisfaction (0 to 10)" }),
      el("div", { class: "range-row" }, range, out));
    s.appendChild(sw);
    var fs = el("fieldset", { class: "field", "data-field": "nps" });
    fs.appendChild(el("legend", { class: "lbl" }, lblText("How likely are you to recommend Liftlane to a colleague? (0 = not at all, 10 = extremely)", true)));
    var grid = el("div", { class: "nps" });
    for (var v = 0; v <= 10; v++) {
      var id = "f-nps-" + v;
      grid.appendChild(el("label", { for: id },
        el("input", { type: "radio", id: id, name: "nps", value: String(v) }),
        el("span", { text: String(v) })));
    }
    fs.appendChild(grid);
    fs.appendChild(errP("nps"));
    s.appendChild(fs);
    return s;
  }

  function textareaStep(i, name, label, intro) {
    var s = stepSection(i, intro);
    var ta = el("textarea", { id: "f-" + name, name: name, maxlength: "1000", rows: "5" });
    var f = field(name, label, ta, true);
    var counter = el("div", { class: "counter", id: "cnt-" + name, "aria-live": "polite", text: "0 / 1000 (at least 25)" });
    f.insertBefore(counter, f.querySelector(".err"));
    ta.addEventListener("input", function () {
      counter.textContent = ta.value.length + " / 1000 (at least 25)";
    });
    s.appendChild(f);
    return s;
  }

  function build7() { return textareaStep(6, "like", "What do you like most about Liftlane?", "Please write at least a sentence."); }

  function build8() {
    var s = textareaStep(7, "improve", "What should we improve?", "Be as specific as you like.");
    s.appendChild(checks("priorities", "Top priorities (optional)", ["Faster app", "More reports", "Better billing", "More integrations", "Lower price", "Better support"]));
    return s;
  }

  function build9() {
    var s = stepSection(8, "Almost done.");
    s.appendChild(radios("price", "How do you find the price?", ["Too expensive", "Fair", "Good value", "Very cheap"], { required: true }));
    s.appendChild(field("support", "Preferred support channel", selectBox("support", "Choose one", ["Email", "Chat", "Phone", "Help centre"]), true));
    s.appendChild(radios("renew", "Will you renew?", ["Definitely", "Probably", "Not sure", "Probably not", "Definitely not"], { required: true }));
    return s;
  }

  function build10() {
    var s = stepSection(9, "Last step. Review and submit.");
    var consent = el("input", { type: "checkbox", id: "f-consent", name: "consent", role: "switch" });
    var cf = el("div", { class: "field", "data-field": "consent" },
      el("label", { class: "switch", for: "f-consent" }, consent, el("span", { class: "track", "aria-hidden": "true" }),
        el("span", { class: "txt" }, lblText("I agree that my answers may be used to improve Liftlane", true))),
      errP("consent"));
    consent.setAttribute("aria-describedby", "err-consent");
    s.appendChild(cf);
    s.appendChild(el("div", { class: "field" },
      el("label", { class: "opt", for: "f-contact" },
        el("input", { type: "checkbox", id: "f-contact", name: "contact" }),
        el("span", { text: "You may contact me" }))));
    var extra = el("textarea", { id: "f-extra", name: "extra", maxlength: "1000", rows: "4" });
    s.appendChild(field("extra", "Anything else? (optional)", extra, false));
    return s;
  }

  // ---------- CAPTCHA ----------
  function randInt(n) {
    var a = new Uint32Array(1);
    if (window.crypto && window.crypto.getRandomValues) { window.crypto.getRandomValues(a); return a[0] % n; }
    return Math.floor(Math.random() * n);
  }
  function rand(min, max) { return min + (randInt(10000) / 10000) * (max - min); }

  function drawCaptcha() {
    var canvas = document.getElementById("cap-canvas");
    var ctx = canvas.getContext("2d");
    var W = canvas.width, H = canvas.height;
    var code = "";
    for (var i = 0; i < 6; i++) code += CAPTCHA_CHARS.charAt(randInt(CAPTCHA_CHARS.length));
    captchaCode = code;

    ctx.fillStyle = "#f1f1ee";
    ctx.fillRect(0, 0, W, H);
    // background speckle
    for (var d = 0; d < 90; d++) {
      ctx.fillStyle = "rgba(" + randInt(160) + "," + randInt(160) + "," + randInt(160) + ",0.25)";
      ctx.fillRect(rand(0, W), rand(0, H), rand(1, 3), rand(1, 3));
    }
    // letters
    var fonts = ["Georgia, serif", "Verdana, sans-serif", "'Courier New', monospace", "Trebuchet MS, sans-serif"];
    var slot = (W - 24) / 6;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    for (var j = 0; j < 6; j++) {
      var size = Math.round(rand(30, 40));
      ctx.save();
      ctx.translate(12 + slot * j + slot / 2 + rand(-3, 3), H / 2 + rand(-8, 8));
      ctx.rotate(rand(-0.45, 0.45));
      ctx.font = "bold " + size + "px " + fonts[randInt(fonts.length)];
      ctx.fillStyle = "rgb(" + randInt(110) + "," + randInt(110) + "," + randInt(110) + ")";
      ctx.fillText(code.charAt(j), 0, 0);
      ctx.restore();
    }
    // noise lines over the letters
    for (var l = 0; l < 6; l++) {
      ctx.strokeStyle = "rgba(" + randInt(180) + "," + randInt(180) + "," + randInt(180) + ",0.7)";
      ctx.lineWidth = rand(1, 2.2);
      ctx.beginPath();
      ctx.moveTo(rand(0, W), rand(0, H));
      ctx.bezierCurveTo(rand(0, W), rand(0, H), rand(0, W), rand(0, H), rand(0, W), rand(0, H));
      ctx.stroke();
    }
    captchaDrawn = true;
    var inp = document.getElementById("f-captcha");
    if (inp) inp.value = "";
    try { Tracker.captchaShown(); } catch (e) { /* tracker must never break the form */ }
  }

  // ---------- validation ----------
  function setError(name, msg) {
    var p = document.getElementById("err-" + name);
    if (p) p.textContent = msg || "";
    var wrap = form.querySelector('[data-field="' + name + '"]');
    if (wrap) wrap.classList.toggle("invalid", !!msg);
    var ctl = document.getElementById("f-" + name);
    if (ctl && ctl.setAttribute) {
      if (msg) ctl.setAttribute("aria-invalid", "true"); else ctl.removeAttribute("aria-invalid");
    }
  }

  function val(name) { var e = form.elements[name]; return e && e.value !== undefined ? String(e.value).trim() : ""; }
  function radioVal(name) {
    var list = form.querySelectorAll('input[name="' + name + '"]');
    for (var i = 0; i < list.length; i++) if (list[i].checked) return list[i].value;
    return "";
  }
  function checkedVals(name) {
    var out = [];
    form.querySelectorAll('input[name="' + name + '"]').forEach(function (c) { if (c.checked) out.push(c.value); });
    return out;
  }

  function reqText(name, msg) { if (!val(name)) { setError(name, msg); return false; } setError(name, ""); return true; }
  function reqRadio(name, msg) { if (!radioVal(name)) { setError(name, msg); return false; } setError(name, ""); return true; }

  var validators = [
    function () { // 1
      var ok = true;
      if (val("name").length === 0) { setError("name", "Please enter your name."); ok = false; } else setError("name", "");
      var em = val("email");
      if (!em) { setError("email", "Please enter your email."); ok = false; }
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(em)) { setError("email", "That email address does not look right."); ok = false; }
      else setError("email", "");
      ok = reqText("role", "Please choose your role.") && ok;
      return ok;
    },
    function () { // 2
      if (captchaSolved) { setError("captcha", ""); return true; }
      var typed = val("captcha").toUpperCase();
      if (!typed) { setError("captcha", "Please type the characters from the picture."); return false; }
      var ok = typed === captchaCode;
      try { Tracker.captchaAttempt(ok); } catch (e) { /* ignore */ }
      if (ok) { captchaSolved = true; setError("captcha", ""); return true; }
      setError("captcha", "That did not match. Here is a new picture.");
      drawCaptcha();
      return false;
    },
    function () { // 3
      var ok = reqRadio("gym_size", "Please choose a size.");
      var m = val("members");
      if (m === "" || !/^\d+$/.test(m)) { setError("members", "Enter a whole number, 0 or more."); ok = false; } else setError("members", "");
      ok = reqRadio("locations", "Please choose the number of locations.") && ok;
      return ok;
    },
    function () { // 4
      var ok = reqText("start_year", "Please choose a year.");
      ok = reqText("years_used", "Please choose how many years.") && ok;
      ok = reqRadio("frequency", "Please choose how often.") && ok;
      return ok;
    },
    function () { // 5
      var ok = true;
      ["g1", "g2", "g3", "g4", "g5"].forEach(function (g) { ok = reqRadio(g, "Please choose a rating.") && ok; });
      return ok;
    },
    function () { // 6
      var ok = reqRadio("attention", "Please answer this question.");
      ok = reqRadio("nps", "Please choose a number from 0 to 10.") && ok;
      return ok;
    },
    function () { return longText("like"); },
    function () { return longText("improve"); },
    function () { // 9
      var ok = reqRadio("price", "Please choose one.");
      ok = reqText("support", "Please choose a channel.") && ok;
      ok = reqRadio("renew", "Please choose one.") && ok;
      return ok;
    },
    function () { // 10
      var c = document.getElementById("f-consent");
      if (!c.checked) { setError("consent", "Please switch this on to submit."); return false; }
      setError("consent", "");
      return true;
    }
  ];

  function longText(name) {
    var v = val(name);
    if (v.length < 25) { setError(name, "Please write at least 25 characters (" + v.length + " so far)."); return false; }
    setError(name, "");
    return true;
  }

  // ---------- step navigation ----------
  function wordCount(section) {
    var clone = section.cloneNode(true);
    clone.querySelectorAll(".hp, .hp-clip, .err, canvas, script, style").forEach(function (n) { n.remove(); });
    var t = (clone.textContent || "").trim();
    return t ? t.split(/\s+/).length : 0;
  }

  function showStep(n) {
    if (current >= 0) { try { Tracker.stepLeave(current); } catch (e) { /* ignore */ } }
    sections.forEach(function (s, i) { s.hidden = i !== n; });
    current = n;
    stepLabel.textContent = "Step " + (n + 1) + " of " + TOTAL;
    stepName.textContent = STEP_TITLES[n];
    barFill.style.width = ((n + 1) / TOTAL * 100) + "%";
    bar.setAttribute("aria-valuenow", String(n + 1));
    backBtn.style.visibility = n === 0 ? "hidden" : "visible";
    nextBtn.textContent = n === TOTAL - 1 ? "Submit" : "Next";
    if (n === 1 && !captchaDrawn) drawCaptcha();
    var overflow = document.documentElement.scrollHeight > window.innerHeight + 20;
    try { Tracker.stepEnter(n, { words: wordCount(sections[n]), overflow: overflow }); } catch (e) { /* ignore */ }
  }

  // ---------- submit ----------
  function buildAnswers() {
    var a = {};
    ["name", "email", "company_website", "captcha", "members", "start_year", "years_used", "device",
     "like", "improve", "support", "extra", "role", "satisfaction"].forEach(function (k) { a[k] = val(k); });
    ["gym_size", "locations", "frequency", "g1", "g2", "g3", "g4", "g5", "attention", "nps", "price", "renew"]
      .forEach(function (k) { a[k] = radioVal(k); });
    a.modules = checkedVals("modules");
    a.priorities = checkedVals("priorities");
    a.consent = document.getElementById("f-consent").checked;
    a.contact = document.getElementById("f-contact").checked;
    a.newsletter_optin_alt = document.getElementById("f-newsletter_optin_alt").checked;
    return a;
  }

  async function submitAll() {
    if (submitting) return;
    submitting = true;
    nextBtn.disabled = true;
    backBtn.disabled = true;
    try {
      try { Tracker.stepLeave(current); } catch (e) { /* ignore */ }
      var telemetry = await Tracker.snapshot();
      var answers = buildAnswers();
      var report = Detector.analyze({ telemetry: telemetry, answers: answers, meta: { currentYear: new Date().getFullYear() } });
      document.getElementById("formArea").hidden = true;
      var container = document.getElementById("result");
      container.hidden = false;
      Result.render(container, report, {
        onRestart: function () { location.reload(); },
        onDownload: function () {
          var payload = { generated_at: new Date().toISOString(), answers: answers, telemetry: telemetry, report: report };
          var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
          var url = URL.createObjectURL(blob);
          var a = document.createElement("a");
          a.href = url;
          a.download = "liftlane-bot-report.json";
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
        }
      });
    } catch (err) {
      submitting = false;
      nextBtn.disabled = false;
      backBtn.disabled = false;
      setError("consent", "Something went wrong. Please try again.");
    }
  }

  // ---------- init ----------
  function init() {
    form = document.getElementById("form");
    stepsRoot = document.getElementById("steps");
    backBtn = document.getElementById("back");
    nextBtn = document.getElementById("next");
    stepLabel = document.getElementById("stepLabel");
    stepName = document.getElementById("stepName");
    barFill = document.getElementById("barFill");
    bar = document.getElementById("bar");

    [build1, build2, build3, build4, build5, build6, build7, build8, build9, build10].forEach(function (b) {
      var s = b();
      sections.push(s);
      stepsRoot.appendChild(s);
    });

    backBtn.addEventListener("click", function () { if (current > 0 && !submitting) showStep(current - 1); });
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (submitting) return;
      if (!validators[current]()) {
        var bad = sections[current].querySelector(".invalid");
        if (bad && bad.scrollIntoView) { /* leave scroll alone so scroll telemetry stays honest */ }
        return;
      }
      if (current < TOTAL - 1) showStep(current + 1);
      else submitAll();
    });

    showStep(0);
  }

  window.App = { version: 1 };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
