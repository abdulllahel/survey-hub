/*
 * Result (global) - thank-you page and bot-likelihood report for the Liftlane demo survey.
 * API: Result.render(container, report, { onRestart, onDownload })
 *   container  - DOM element that receives the page (its content is replaced)
 *   report     - object returned by Detector.analyze()
 *   onRestart  - called by "Start again"
 *   onDownload - called by "Download report (JSON)"
 * All text goes in through textContent; no innerHTML is used. Styles are injected once (class prefix rs-).
 */
(function (global) {
  "use strict";

  var STYLE_ID = "rs-style";
  var ACCENT = "#e4572e";

  var CSS = [
    ".rs-root{font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1f2430;max-width:100%;overflow-wrap:anywhere;box-sizing:border-box}",
    ".rs-root *{box-sizing:border-box}",
    ".rs-root h2{font-size:26px;line-height:1.2;margin:0 0 6px}",
    ".rs-root h3{font-size:18px;line-height:1.3;margin:28px 0 10px;padding-bottom:6px;border-bottom:2px solid " + ACCENT + "}",
    ".rs-root p{margin:0 0 10px}",
    ".rs-note{color:#5b6270}",
    ".rs-top{display:flex;flex-wrap:wrap;gap:20px;align-items:center;margin:20px 0 6px}",
    ".rs-gauge{--rs-pct:0;--rs-col:#2e9e5b;width:132px;height:132px;border-radius:50%;flex:0 0 auto;display:flex;align-items:center;justify-content:center;background:conic-gradient(var(--rs-col) calc(var(--rs-pct) * 1%),#e6e8ec 0)}",
    ".rs-gauge-in{width:96px;height:96px;border-radius:50%;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1}",
    ".rs-gauge-num{font-size:34px;font-weight:700}",
    ".rs-gauge-sub{font-size:11px;color:#5b6270;margin-top:4px}",
    ".rs-sum{flex:1 1 200px;min-width:0}",
    ".rs-verdict{display:inline-block;font-size:18px;font-weight:700;padding:4px 12px;border-radius:999px;border:2px solid currentColor;margin-bottom:8px}",
    ".rs-low{color:#1d7a43}.rs-mid{color:#9a6200}.rs-high{color:#b3261e}",
    ".rs-counts{margin:0;color:#3a404c}",
    ".rs-how{background:#faf6f4;border-left:4px solid " + ACCENT + ";padding:12px 14px;border-radius:6px;margin-top:16px}",
    ".rs-how h3{margin:0 0 6px;padding:0;border:0;font-size:16px}",
    ".rs-formula{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px;background:#fff;border:1px solid #eadfda;border-radius:4px;padding:8px;margin:8px 0}",
    ".rs-card{border:1px solid #dcdfe4;border-radius:8px;margin:0 0 10px;background:#fff;overflow:hidden}",
    ".rs-card.rs-hit{border-color:#e9b3ad;border-left:5px solid #b3261e}",
    ".rs-card>summary{cursor:pointer;padding:10px 12px;display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;list-style:none}",
    ".rs-card>summary::-webkit-details-marker{display:none}",
    ".rs-card>summary:before{content:'\\25B8';color:#5b6270;flex:0 0 auto}",
    ".rs-card[open]>summary:before{content:'\\25BE'}",
    ".rs-card>summary:focus-visible,.rs-btn:focus-visible,.rs-link:focus-visible{outline:3px solid #1a5fd0;outline-offset:2px}",
    ".rs-name{font-weight:600;flex:1 1 140px;min-width:0}",
    ".rs-chip{font-size:12px;font-weight:700;padding:2px 8px;border-radius:999px;border:1px solid currentColor;white-space:nowrap}",
    ".rs-chip-hit{color:#b3261e;background:#fdecea}",
    ".rs-chip-pass{color:#1d7a43;background:#e8f5ec}",
    ".rs-chip-na{color:#5b6270;background:#eef0f3}",
    ".rs-chip-w{color:#3a404c;background:#f3f4f6;border-color:#c9cdd4;font-weight:600}",
    ".rs-obs{flex:1 1 100%;margin:0;color:#3a404c;font-size:14px;padding-left:18px}",
    ".rs-body{padding:2px 14px 12px 14px;border-top:1px solid #eceef1}",
    ".rs-body p{margin:8px 0 0;font-size:14px}",
    ".rs-lab{font-weight:700;color:#1f2430}",
    ".rs-cat{font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:#5b6270;margin:14px 0 6px}",
    ".rs-empty{padding:12px;border:1px dashed #b8bec8;border-radius:8px;color:#3a404c;background:#f7f8fa}",
    ".rs-so{padding:10px 12px;border:1px solid #dcdfe4;border-radius:8px;margin:0 0 8px;background:#fafbfc}",
    ".rs-so p{margin:4px 0 0;font-size:14px}",
    ".rs-so-name{font-weight:600;margin:0}",
    ".rs-wrap{overflow-x:auto;max-width:100%;-webkit-overflow-scrolling:touch}",
    ".rs-table{border-collapse:collapse;width:100%;min-width:480px;font-size:14px}",
    ".rs-table th,.rs-table td{border:1px solid #dcdfe4;padding:8px;text-align:left;vertical-align:top}",
    ".rs-table th{background:#f3f4f6}",
    ".rs-link{color:#1a5fd0;text-decoration:underline}",
    ".rs-actions{display:flex;flex-wrap:wrap;gap:10px;margin:28px 0 4px}",
    ".rs-btn{font:inherit;font-weight:600;padding:11px 18px;border-radius:8px;cursor:pointer;min-height:44px;border:2px solid " + ACCENT + ";background:#fff;color:#b8401f}",
    ".rs-btn-primary{background:" + ACCENT + ";color:#fff}",
    ".rs-btn:hover{filter:brightness(.95)}",
    "@media (max-width:420px){.rs-root h2{font-size:22px}.rs-top{gap:14px}.rs-btn{flex:1 1 100%}}"
  ].join("\n");

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var s = document.createElement("style");
    s.id = STYLE_ID;
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function labelled(label, text) {
    var p = el("p");
    p.appendChild(el("span", "rs-lab", label + ": "));
    p.appendChild(document.createTextNode(String(text === undefined || text === null ? "" : text)));
    return p;
  }

  function weightText(w) {
    return "weight " + (typeof w === "number" ? w.toFixed(2).replace(/0$/, "") : "?");
  }

  function signalCard(sig, open) {
    var state = sig.state === "hit" ? "hit" : sig.state === "pass" ? "pass" : "na";
    var d = el("details", "rs-card" + (state === "hit" ? " rs-hit" : ""));
    if (open) d.open = true;
    var sum = el("summary");
    var chipLabel = state === "hit" ? "Triggered" : state === "pass" ? "Passed" : "Not enough data";
    sum.appendChild(el("span", "rs-chip rs-chip-" + state, chipLabel));
    sum.appendChild(el("span", "rs-name", sig.name));
    if (state === "hit") sum.appendChild(el("span", "rs-chip rs-chip-w", weightText(sig.weight)));
    sum.appendChild(el("p", "rs-obs", "Observed: " + (sig.observed || "")));
    d.appendChild(sum);
    var body = el("div", "rs-body");
    body.appendChild(labelled("What", sig.what));
    body.appendChild(labelled("Why", sig.why));
    body.appendChild(labelled("Limits", sig.limits));
    body.appendChild(labelled("Used by", sig.platforms || "No platform documentation found in the sources we checked"));
    d.appendChild(body);
    return d;
  }

  function byWeightDesc(a, b) {
    return (b.weight || 0) - (a.weight || 0);
  }

  function section(parent, title, id) {
    var h = el("h3", null, title);
    if (id) h.id = id;
    parent.appendChild(h);
  }

  function groupedCards(parent, list, open, sorter) {
    var cats = [];
    var map = {};
    list.forEach(function (s) {
      var c = s.category || "Other";
      if (!map[c]) { map[c] = []; cats.push(c); }
      map[c].push(s);
    });
    cats.forEach(function (c) {
      parent.appendChild(el("p", "rs-cat", c));
      var items = map[c].slice();
      if (sorter) items.sort(sorter);
      items.forEach(function (s) { parent.appendChild(signalCard(s, open)); });
    });
  }

  function platformTable(parent) {
    var rows = (global.Detector && global.Detector.platformTable) || [];
    var d = el("details", "rs-card");
    var sum = el("summary");
    sum.appendChild(el("span", "rs-name", "How popular survey platforms compare"));
    d.appendChild(sum);
    var body = el("div", "rs-body");
    body.appendChild(el("p", "rs-note", "Public documentation only. Where a method is not confirmed in the documentation we checked, the row says so."));
    var wrap = el("div", "rs-wrap");
    wrap.tabIndex = 0;
    wrap.setAttribute("role", "region");
    wrap.setAttribute("aria-label", "Survey platform comparison table");
    var t = el("table", "rs-table");
    var thead = el("thead");
    var hr = el("tr");
    ["Platform", "Documented methods", "Verified", "Source"].forEach(function (h) {
      var th = el("th", null, h);
      th.scope = "col";
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    t.appendChild(thead);
    var tb = el("tbody");
    rows.forEach(function (r) {
      var tr = el("tr");
      var th = el("th", null, r.platform);
      th.scope = "row";
      tr.appendChild(th);
      tr.appendChild(el("td", null, r.methods));
      tr.appendChild(el("td", null, r.verified ? "Yes, verified" : "Not confirmed"));
      var td = el("td");
      var url = typeof r.sourceUrl === "string" ? r.sourceUrl : "";
      if (/^https?:\/\//i.test(url)) {
        var a = el("a", "rs-link", "Source");
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        td.appendChild(a);
      } else {
        td.textContent = "None";
      }
      tr.appendChild(td);
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    wrap.appendChild(t);
    body.appendChild(wrap);
    d.appendChild(body);
    parent.appendChild(d);
  }

  function render(container, report, opts) {
    opts = opts || {};
    report = report || {};
    injectStyle();
    while (container.firstChild) container.removeChild(container.firstChild);

    var score = Math.max(0, Math.min(100, Math.round(Number(report.score) || 0)));
    var tone = score >= 60 ? "high" : score >= 30 ? "mid" : "low";
    var colour = tone === "high" ? "#b3261e" : tone === "mid" ? "#c77d00" : "#2e9e5b";
    var verdict = report.verdict || (score >= 60 ? "Likely automated" : score >= 30 ? "Suspicious" : "Likely human");
    var signals = Array.isArray(report.signals) ? report.signals : [];
    var counts = report.counts || {};

    var root = el("div", "rs-root");
    root.appendChild(el("h2", null, "Thank you!"));
    root.appendChild(el("p", "rs-note", "Nothing was sent anywhere. This is a demo with no server, and your answers stayed in this page."));

    var top = el("div", "rs-top");
    var gauge = el("div", "rs-gauge");
    gauge.style.setProperty("--rs-pct", String(score));
    gauge.style.setProperty("--rs-col", colour);
    gauge.setAttribute("role", "img");
    gauge.setAttribute("aria-label", "Bot likelihood score " + score + " out of 100, " + verdict);
    var gin = el("div", "rs-gauge-in");
    gin.appendChild(el("span", "rs-gauge-num", score));
    gin.appendChild(el("span", "rs-gauge-sub", "out of 100"));
    gauge.appendChild(gin);
    top.appendChild(gauge);

    var sum = el("div", "rs-sum");
    sum.appendChild(el("div", "rs-verdict rs-" + tone, "Verdict: " + verdict));
    sum.appendChild(el("p", "rs-counts",
      (counts.checked || 0) + " checks run: " + (counts.hit || 0) + " triggered, " + (counts.pass || 0) +
      " passed, " + (counts.na || 0) + " without enough data. " + (counts.serverOnly || 0) + " more need a server."));
    top.appendChild(sum);
    root.appendChild(top);

    var how = el("div", "rs-how");
    how.appendChild(el("h3", null, "How the score is calculated"));
    how.appendChild(el("p", null, "Each triggered signal has a weight between 0 and 1. The score combines them so that more and stronger signals push it toward 100."));
    if (report.formula) how.appendChild(el("p", "rs-formula", report.formula));
    how.appendChild(el("p", "rs-note", "This is a heuristic and it can be wrong: a real person can trigger signals and an automated tool can trigger none. Real systems verify on a server, using information a web page cannot see."));
    root.appendChild(how);

    var hits = signals.filter(function (s) { return s.state === "hit"; });
    var passes = signals.filter(function (s) { return s.state === "pass"; });
    var nas = signals.filter(function (s) { return s.state === "na"; });

    section(root, "Why we think this");
    if (!hits.length) {
      root.appendChild(el("div", "rs-empty", "No signals were triggered."));
    } else {
      hits.sort(byWeightDesc).forEach(function (s) { root.appendChild(signalCard(s, true)); });
    }

    section(root, "Checks passed (" + passes.length + ")");
    if (!passes.length) root.appendChild(el("div", "rs-empty", "No checks passed."));
    else groupedCards(root, passes, false, byWeightDesc);

    section(root, "Not enough data (" + nas.length + ")");
    if (!nas.length) root.appendChild(el("div", "rs-empty", "Every check had enough data."));
    else groupedCards(root, nas, false, byWeightDesc);

    section(root, "Needs a server (not evaluated)");
    root.appendChild(el("p", "rs-note", "These checks are not scored here because a web page alone cannot perform them."));
    var so = Array.isArray(report.serverOnly) ? report.serverOnly : [];
    so.forEach(function (s) {
      var box = el("div", "rs-so");
      box.appendChild(el("p", "rs-so-name", s.name));
      box.appendChild(labelled("What", s.what));
      box.appendChild(labelled("Why", s.why));
      box.appendChild(labelled("Used by", s.platforms || "No platform documentation found in the sources we checked"));
      root.appendChild(box);
    });

    section(root, "Platform comparison");
    platformTable(root);

    var actions = el("div", "rs-actions");
    var dl = el("button", "rs-btn rs-btn-primary", "Download report (JSON)");
    dl.type = "button";
    dl.addEventListener("click", function () { if (typeof opts.onDownload === "function") opts.onDownload(); });
    var re = el("button", "rs-btn", "Start again");
    re.type = "button";
    re.addEventListener("click", function () { if (typeof opts.onRestart === "function") opts.onRestart(); });
    actions.appendChild(dl);
    actions.appendChild(re);
    root.appendChild(actions);

    container.appendChild(root);
    try { root.scrollIntoView({ block: "start" }); } catch (e) { /* ignore */ }
  }

  global.Result = { render: render };
})(typeof window !== "undefined" ? window : globalThis);
