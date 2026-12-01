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
  function safePath(value) {
    try {
      var u = new URL(value, location.href);
      // Only public, generated assets; user attachment names may contain private data.
      return /\/(assets\/(js|css|vendor|problems)\/[a-zA-Z0-9_./-]+)$/.test(u.pathname)
        ? u.pathname.slice(-200) : (u.pathname.indexOf("/storage/") >= 0 ? "attachment" : "external-or-other");
    } catch (_) { return ""; }
  }
  function record(action, code, status, duration, context) {
    if (actions.indexOf(action) < 0 || codes.indexOf(code) < 0) return;
    var match = location.pathname.match(/\/chapters\/ch\d+\/(\d+)_([\d]+)\.html$/);
    var row = {
      time: new Date().toISOString(), action: action, code: code,
      exercise: match ? match[1] + "." + match[2] : "",
      status: Math.max(0, Math.min(599, Number(status) || 0)),
      duration: Math.max(0, Math.min(120000, Math.round(Number(duration) || 0)))
    };
    context = context || {};
    row.page = /\/(submit|answers|admin)\.html$/.test(location.pathname)
      ? location.pathname.split("/").pop() : (match ? "exercise" : "other");
    row.online = typeof navigator === "undefined" ? null : navigator.onLine;
    row.method = /^(GET|POST|PATCH|DELETE)$/.test(context.method || "") ? context.method : "";
    row.serverCode = /^[A-Z0-9_]{1,30}$/.test(context.serverCode || "") ? context.serverCode : "";
    row.resource = context.resource ? safePath(context.resource) : "";
    row.column = Math.max(0, Number(context.column) || 0);
    row.line = Math.max(0, Number(context.line) || 0);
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
        var reportBody = { p_action: row.action, p_code: row.code, p_exercise: row.exercise, p_status: row.status, p_duration: row.duration };
        var details = { page: row.page, online: row.online, method: row.method, serverCode: row.serverCode, resource: row.resource, line: row.line, column: row.column };
        var res = await fetch(sb.url.replace(/\/$/, "") + "/rest/v1/rpc/report_frontend_event_v2", {
          method: "POST", headers: { "content-type": "application/json", apikey: sb.anonKey, authorization: "Bearer " + sb.anonKey },
          body: JSON.stringify(Object.assign({}, reportBody, { p_details: details })),
          signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined
        });
        if (res.status === 404) {
          res = await fetch(sb.url.replace(/\/$/, "") + "/rest/v1/rpc/report_frontend_event", {
            method: "POST", headers: { "content-type": "application/json", apikey: sb.anonKey, authorization: "Bearer " + sb.anonKey },
            body: JSON.stringify(reportBody), signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined
          });
        }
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
  window.addEventListener("error", function (e) { record(e.target && e.target !== window ? "resource" : "runtime", "exception", 0, 0, { line: e.lineno, column: e.colno, resource: e.filename || (e.target && (e.target.src || e.target.href)) }); }, true);
  window.addEventListener("unhandledrejection", function (e) { if (e.reason && e.reason.name === "BackendError") return; record("runtime", "rejection"); });
  window.addEventListener("online", flush);
  if (config.cloud === true) { setInterval(flush, 60000); flush(); }
})();
