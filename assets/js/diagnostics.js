/* Deliberately structured: never store messages, bodies, URLs, or credentials. */
(function () {
  "use strict";
  var key = "suw-diagnostics-v1", queueKey = key + "-pending";
  var actions = ["answers", "translations", "my-submissions", "upload", "submit", "edit", "withdraw", "delete", "runtime", "resource"];
  var codes = ["ok", "http", "network", "timeout", "exception", "rejection", "retry", "exhausted", "render"];
  var config = (window.SITE_CONFIG || {}).diagnostics || {};
  var sb = ((window.SITE_CONFIG || {}).submission || {}).supabase || {};
  var busy = false, timer, sent = Object.create(null);
  function read(k) {
    try { var rows = JSON.parse(localStorage.getItem(k) || "[]"); return Array.isArray(rows) ? rows : []; }
    catch (_) { return []; }
  }
  function write(k, rows) { try { localStorage.setItem(k, JSON.stringify(rows.slice(-100))); } catch (_) {} }
  function record(action, code, status, duration) {
    if (actions.indexOf(action) < 0 || codes.indexOf(code) < 0) return;
    var match = location.pathname.match(/\/chapters\/ch\d+\/(\d+)_([\d]+)\.html$/);
    var row = {
      time: new Date().toISOString(), action: action, code: code,
      exercise: match ? match[1] + "." + match[2] : "",
      status: Math.max(0, Math.min(599, Number(status) || 0)),
      duration: Math.max(0, Math.min(120000, Math.round(Number(duration) || 0)))
    };
    var signature = [row.action, row.code, row.exercise, row.status].join(":");
    if (code !== "ok" && sent[signature] && Date.now() - sent[signature] < 60000) return;
    sent[signature] = Date.now();
    write(key, read(key).concat(row));
    if (code !== "ok" && config.cloud === true) {
      write(queueKey, read(queueKey).concat(row));
      clearTimeout(timer); timer = setTimeout(flush, 2000);
    }
  }
  async function flush() {
    if (busy || config.cloud !== true || !sb.url || !sb.anonKey) return;
    busy = true;
    try {
      // Bound each flush; leave failed records for the next online/timer event.
      for (var i = 0; i < 10; i++) {
        var pending = read(queueKey), row = pending[0];
        if (!row) break;
        var res = await fetch(sb.url.replace(/\/$/, "") + "/rest/v1/rpc/report_frontend_event", {
          method: "POST", headers: { "content-type": "application/json", apikey: sb.anonKey, authorization: "Bearer " + sb.anonKey },
          body: JSON.stringify({ p_action: row.action, p_code: row.code, p_exercise: row.exercise, p_status: row.status, p_duration: row.duration }),
          signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined
        });
        if (!res.ok) break;
        // Read again to preserve events added while the request was pending.
        var latest = read(queueKey);
        if (latest[0] && JSON.stringify(latest[0]) === JSON.stringify(row)) write(queueKey, latest.slice(1));
      }
    } catch (_) { /* Reporting must never interfere with submissions. */ }
    finally { busy = false; }
  }
  window.SUWDiagnostics = { record: record, read: function () { return read(key); }, flush: flush,
    download: function () {
      var url = URL.createObjectURL(new Blob([JSON.stringify(read(key), null, 2)], { type: "application/json" }));
      var a = document.createElement("a"); a.href = url; a.download = "suw-diagnostics.json"; a.click();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }
  };
  window.addEventListener("error", function (e) { record(e.target && e.target !== window ? "resource" : "runtime", "exception"); }, true);
  window.addEventListener("unhandledrejection", function () { record("runtime", "rejection"); });
  window.addEventListener("online", flush);
  if (config.cloud === true) { setInterval(flush, 60000); flush(); }
})();
