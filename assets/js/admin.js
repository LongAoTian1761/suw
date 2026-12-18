/* 老师用的网页批改界面。

   老师用自己的邮箱密码登录（Supabase 内置账号系统），登录后凭令牌读写数据。
   **不在 teachers 名单里的人什么也读不到** —— 这是数据库的行级权限说了算的，
   前端拦不住也没关系。公开密钥写在页面里是安全的。 */
(function () {
  "use strict";

  var OEM = window.OEM;
  if (!OEM) return;

  var CFG = (window.SITE_CONFIG && window.SITE_CONFIG.submission) || {};
  var SB = CFG.supabase || {};
  var BASE = String(SB.url || "").replace(/\/+$/, "");
  var KEY = String(SB.anonKey || "");
  var TABLE = SB.table || "submissions";
  var BUCKET = SB.bucket || "answer-uploads";
  var SESSION_KEY = "oem-admin-session-v1";
  var WITHDRAWN_FEEDBACK = "<!-- teacher-feedback:withdrawn -->\n";

  var COLS =
    "id,created_at,updated_at,exercise,author,author_note,title,body,tags," +
    "attachments,status,grade,feedback,feedback_attachments,graded_at,revision";

  var LABEL = {
    verified: "已发布",
    peer: "同学解答",
    alternative: "另一种思路",
    pending: "待审核",
    withdrawn: "已撤回",
    rejected: "已撤下",
  };

  var els = {};
  [
    "admin-login", "admin-panel", "admin-email", "admin-password",
    "admin-signin", "admin-login-msg", "admin-who", "admin-signout",
    "admin-status", "admin-search", "admin-reload", "admin-count",
    "admin-list", "admin-detail",
  ].forEach(function (id) {
    els[id] = document.getElementById(id);
  });

  var rows = [];
  var current = null;
  var QUESTIONS = {}; /* 题号 → 题面，用来在批改时对照 */

  /* 题库是静态文件，直接取来用；取不到也不影响批改，只是看不到题面 */
  function loadQuestions() {
    return fetch(OEM.url("data/course.json"))
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (!data || !data.chapters) return;
        data.chapters.forEach(function (chapter) {
          (chapter.exercises || []).forEach(function (exercise) {
            QUESTIONS[exercise.id] = {
              title: exercise.title,
              titleZh: exercise.titleZh,
              problem: exercise.problem,
              problemZh: exercise.problemZh,
              figures: exercise.figures || [],
            };
          });
        });
      })
      .catch(function () {
        /* 忽略：没题面也能批改 */
      });
  }

  /* 批改页的题目对照块：老师得先看到题，才知道学生在答什么 */
  function questionBlock(id) {
    var q = QUESTIONS[id];
    if (!q) return '<div class="admin-question" data-pending="1" hidden></div>';
    var figures = (q.figures || [])
      .map(function (f) {
        return (
          '<figure class="admin-question__fig"><img src="' +
          OEM.escAttr(OEM.url(f.src)) +
          '" alt="' +
          OEM.escAttr(f.caption || "") +
          '" loading="lazy"><figcaption>' +
          OEM.esc(f.caption || "") +
          "</figcaption></figure>"
        );
      })
      .join("");
    return (
      '<details class="admin-question" open>' +
      "<summary>题目 " +
      OEM.esc(id) +
      (q.titleZh ? " · " + OEM.esc(q.titleZh) : q.title ? " · " + OEM.esc(q.title) : "") +
      "</summary>" +
      '<div class="admin-question__body">' +
      figures +
      '<div class="admin-question__text">' +
      OEM.md(q.problemZh || q.problem || "") +
      "</div>" +
      (q.problem && q.problemZh
        ? '<details class="admin-question__en"><summary>英文原文</summary><div class="admin-question__text">' +
          OEM.md(q.problem) +
          "</div></details>"
        : "") +
      "</div></details>"
    );
  }

  /* ------------------------------------------------------------ 会话 */

  function session() {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
    } catch (e) {
      return null;
    }
  }

  function setSession(s) {
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    } catch (e) {}
  }

  function clearSession() {
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch (e) {}
  }

  /* 登录成功的老师，本机留个标记：公开页面的导航栏会据此多出一个
     「批改台」入口，学生那台设备没有这个标记，也就看不到。 */
  var TEACHER_KEY = "oem-teacher-device";

  function markTeacher() {
    try {
      localStorage.setItem(TEACHER_KEY, "1");
    } catch (e) {}
  }

  function clearTeacherFlag() {
    try {
      localStorage.removeItem(TEACHER_KEY);
    } catch (e) {}
  }

  function headers(extra) {
    var s = session();
    var h = { apikey: KEY, accept: "application/json", "content-type": "application/json" };
    h.authorization = "Bearer " + (s && s.access_token ? s.access_token : KEY);
    if (extra) Object.keys(extra).forEach(function (k) { h[k] = extra[k]; });
    return h;
  }

  function msg(text, tone) {
    if (!els["admin-login-msg"]) return;
    els["admin-login-msg"].textContent = text || "";
    if (tone) els["admin-login-msg"].setAttribute("data-tone", tone);
    else els["admin-login-msg"].removeAttribute("data-tone");
  }

  function tokenRequest(body) {
    return fetch(BASE + "/auth/v1/token?grant_type=" + body.grant_type, {
      method: "POST",
      headers: { apikey: KEY, "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) {
          throw new Error(
            data.error_description || data.msg || data.error || "HTTP " + res.status,
          );
        }
        return data;
      });
    });
  }

  function login(email, password) {
    return tokenRequest({ grant_type: "password", email: email, password: password }).then(
      function (d) {
        setSession({
          access_token: d.access_token,
          refresh_token: d.refresh_token,
          expires_at: Date.now() + (Number(d.expires_in) || 3600) * 1000,
          email: (d.user && d.user.email) || email,
        });
        return d;
      },
    );
  }

  /* 令牌一小时过期，过期前自动续期；续不了就请老师重新登录 */
  function ensureFresh() {
    var s = session();
    if (!s || !s.access_token) return Promise.resolve(null);
    if (s.expires_at && Date.now() < s.expires_at - 60000) return Promise.resolve(s);
    if (!s.refresh_token) {
      clearSession();
      return Promise.resolve(null);
    }
    return tokenRequest({ grant_type: "refresh_token", refresh_token: s.refresh_token })
      .then(function (d) {
        setSession({
          access_token: d.access_token,
          refresh_token: d.refresh_token || s.refresh_token,
          expires_at: Date.now() + (Number(d.expires_in) || 3600) * 1000,
          email: (d.user && d.user.email) || s.email,
        });
        return session();
      })
      .catch(function () {
        clearSession();
        return null;
      });
  }

  /* ------------------------------------------------------------ 数据 */

  function api(path, options) {
    return ensureFresh().then(function (s) {
      if (!s) throw new Error("登录已过期，请重新登录。");
      return fetch(BASE + path, Object.assign({ headers: headers() }, options || {}));
    });
  }

  function isTeacher() {
    return api("/rest/v1/rpc/is_teacher", {
      method: "POST",
      body: JSON.stringify({}),
    })
      .then(function (res) {
        return res.ok ? res.json() : false;
      })
      .catch(function () {
        return false;
      });
  }

  function load() {
    if (els["admin-count"]) els["admin-count"].textContent = "读取中…";
    return api(
      "/rest/v1/" + TABLE + "?select=" + COLS + "&order=created_at.desc&limit=500",
    )
      .then(function (res) {
        if (!res.ok) {
          return res.text().then(function (t) {
            throw new Error("读取失败：" + t.slice(0, 160));
          });
        }
        return res.json();
      })
      .then(function (data) {
        rows = data || [];
        return api('/rest/v1/teacher_feedback_drafts?select=submission_id,body,attachments,updated_at').then(function (res) {
          if (!res.ok) return [];
          return res.json();
        }).then(function (drafts) {
          rows.forEach(function (row) {
            row.feedbackDraft = drafts.filter(function (d) { return d.submission_id === row.id; })[0] || null;
          });
          renderList();
        });
      });
  }

  function saveDraft(id, body, attachments) {
    return api('/rest/v1/teacher_feedback_drafts?on_conflict=submission_id', {
      method: 'POST',
      headers: headers({ prefer: 'resolution=merge-duplicates,return=representation' }),
      body: JSON.stringify({ submission_id: id, body: body, attachments: attachments, updated_at: new Date().toISOString() }),
    }).then(function (res) {
      if (!res.ok) throw new Error('草稿保存失败，请确认已执行 feedback-drafts.sql 数据库升级。');
      return res.json();
    });
  }

  function save(id, patch) {
    return api(
      "/rest/v1/" + TABLE + "?id=eq." + encodeURIComponent(id) +
        "&select=id,status,grade,feedback,feedback_attachments,graded_at",
      {
      method: "PATCH",
      headers: headers({ prefer: "return=representation" }),
      body: JSON.stringify(patch),
      },
    ).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (t) {
          throw new Error("保存失败：" + t.slice(0, 160));
        });
      }
      return res.json().then(function (saved) {
        if (!Array.isArray(saved) || saved.length !== 1 || saved[0].id !== id) {
          throw new Error("保存未生效：数据库没有更新这条答案，请检查老师权限。 ");
        }
        ["status", "grade", "feedback"].forEach(function (field) {
          if (Object.prototype.hasOwnProperty.call(patch, field) && saved[0][field] !== patch[field]) {
            throw new Error("保存未生效：数据库拒绝修改“" + field + "”字段。");
          }
        });
        if (Object.prototype.hasOwnProperty.call(patch, "feedback_attachments")) {
          // jsonb reorders object keys; compare values rather than serialized key order.
          var actualFiles = saved[0].feedback_attachments || [];
          var expectedFiles = patch.feedback_attachments || [];
          if (actualFiles.length !== expectedFiles.length || expectedFiles.some(function (file, i) {
            return !actualFiles[i] || Object.keys(file).some(function (key) {
              return actualFiles[i][key] !== file[key];
            });
          })) throw new Error("保存未生效：数据库拒绝修改批语附件。");
        }
        return load().then(function () { return saved[0]; });
      });
    });
  }

  function fileSize(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + " KB";
    return (bytes / 1024 / 1024).toFixed(1) + " MB";
  }

  function uploadFeedbackFile(id, file) {
    // Storage object keys must be ASCII; keep the original name in metadata only.
    var extension = /\.(png|jpe?g|gif|webp|bmp|avif|svg|pdf)$/i.exec(file.name || "");
    var safe = "attachment" + (extension ? "." + extension[1].toLowerCase() : "");
    var path = "teacher-feedback/" + id + "/" + Date.now() + "-" +
      Math.random().toString(36).slice(2, 8) + "-" + safe;
    return ensureFresh().then(function (s) {
      if (!s) throw new Error("登录已过期，请重新登录。");
      return fetch(BASE + "/storage/v1/object/" + BUCKET + "/" +
        path.split("/").map(encodeURIComponent).join("/"), {
        method: "POST",
        headers: {
          apikey: KEY,
          authorization: "Bearer " + s.access_token,
          "content-type": file.type || "application/octet-stream",
          "x-upsert": "false",
        },
        body: file,
      });
    }).then(function (res) {
      if (!res.ok) return res.text().then(function (t) {
        throw new Error("附件上传失败：" + t.slice(0, 120));
      });
      return {
        name: file.name,
        type: file.type || "application/octet-stream",
        size: fileSize(file.size),
        bytes: file.size,
        path: path,
        url: BASE + "/storage/v1/object/public/" + BUCKET + "/" +
          path.split("/").map(encodeURIComponent).join("/"),
      };
    });
  }

  function remove(id) {
    return api("/rest/v1/" + TABLE + "?id=eq." + encodeURIComponent(id), {
      method: "DELETE",
      headers: headers({ prefer: "return=minimal" }),
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (t) {
          throw new Error("删除失败：" + t.slice(0, 160));
        });
      }
      current = null;
      if (els["admin-detail"]) {
        els["admin-detail"].innerHTML = '<div class="admin-empty">左边选一条作业开始批改。</div>';
      }
      return load();
    });
  }

  /* -------------------------------------------------------------- 视图 */

  function isGraded(r) {
    var draft = r.feedbackDraft;
    return !!(r.graded_at || r.grade || r.feedback ||
      (r.feedback_attachments || []).length ||
      (draft && (draft.body.trim() || (draft.attachments || []).length)));
  }

  function filtered() {
    var q = (els["admin-search"] && els["admin-search"].value || "").trim().toLowerCase();
    var st = els["admin-status"] && els["admin-status"].value || "";
    return rows.filter(function (r) {
      if (st === "graded" ? !isGraded(r) : st && r.status !== st) return false;
      if (!q) return true;
      return (
        r.exercise + " " + r.author + " " + (r.author_note || "") + " " +
        (r.title || "") + " " + r.body
      )
        .toLowerCase()
        .indexOf(q) > -1;
    });
  }

  function renderList() {
    if (!els["admin-list"]) return;
    var list = filtered().slice().sort(function (a, b) {
      var rank = function (r) {
        if (r.status === "pending") return 0;
        if (!isGraded(r)) return 1;
        return 2;
      };
      var d = rank(a) - rank(b);
      return d || String(b.created_at).localeCompare(String(a.created_at));
    });

    if (els["admin-count"]) {
      els["admin-count"].textContent = list.length + " / " + rows.length + " 条";
    }
    if (!list.length) {
      els["admin-list"].innerHTML = '<div class="admin-empty">没有符合条件的作业。</div>';
      return;
    }
    if (!current || !list.some(function (r) { return r.id === current.id; })) {
      open(list[0].id);
      return;
    }
    els["admin-list"].innerHTML = list
      .map(function (r) {
        var graded = isGraded(r) ? " · 已批" : "";
        return (
          '<button type="button" class="admin-item" data-id="' + OEM.escAttr(r.id) + '"' +
          (current && current.id === r.id ? ' aria-selected="true"' : "") + ">" +
          '<span class="admin-item__top">' +
          '<span class="admin-item__ex">' + OEM.esc(r.exercise) + "</span>" +
          '<span class="admin-item__who">' + OEM.esc(r.author) + "</span>" +
          '<span class="pill pill--' + OEM.escAttr(r.status) + '">' +
          OEM.esc(LABEL[r.status] || r.status) + "</span></span>" +
          '<span class="admin-item__sub">' +
          OEM.esc(String(r.created_at).slice(0, 16).replace("T", " ")) + graded +
          (r.author_note ? " · " + OEM.esc(r.author_note) : "") +
          "</span></button>"
        );
      })
      .join("");
  }

  function open(id) {
    current = rows.filter(function (r) { return r.id === id; })[0] || null;
    if (!current) return;
    renderList();
    var r = current;
    var draft = r.feedbackDraft;
    var feedbackFiles = (draft ? draft.attachments : r.feedback_attachments) || [];
    feedbackFiles = feedbackFiles.slice();
    var pendingFeedbackFiles = [];
    els["admin-detail"].innerHTML =
      "<h2>习题 " + OEM.esc(r.exercise) + " · " + OEM.esc(r.author) + "</h2>" +
      '<p class="admin-meta">提交于 ' +
      OEM.esc(String(r.created_at).slice(0, 16).replace("T", " ")) +
      (r.updated_at && r.updated_at !== r.created_at
        ? "（修改于 " + OEM.esc(String(r.updated_at).slice(0, 16).replace("T", " ")) + "）"
        : "") +
      (r.author_note ? "　班级/学号：" + OEM.esc(r.author_note) : "") +
      (r.revision > 1 ? "　第 " + r.revision + " 版" : "") +
      "</p>" +
      (r.title ? "<h3>" + OEM.esc(r.title) + "</h3>" : "") +
      questionBlock(r.exercise) +
      '<div class="admin-answer">' + OEM.bodyHtml(r.body, r.attachments) + "</div>" +
      /* 和习题页用同一套渲染：图片附件直接显示，其它文件给下载链接 */
      OEM.attachmentList(r.attachments) +
      '<div class="admin-form">' +
      '<div class="admin-row">' +
      '<label for="g-grade">等级 / 分数</label>' +
      '<input type="text" id="g-grade" maxlength="20" placeholder="例如：A、85、已阅" value="' +
      OEM.escAttr(r.grade || "") + '">' +
      '<select id="g-status">' +
      ["verified", "peer", "alternative", "pending", "withdrawn", "rejected"]
        .map(function (s) {
          return '<option value="' + s + '"' + (r.status === s ? " selected" : "") + ">" +
            LABEL[s] + "</option>";
        })
        .join("") +
      "</select></div>" +
      '<div class="admin-feedback-head"><label for="g-feedback">批语（支持 Markdown 与 LaTeX，会公开显示在答案下面）</label>' +
      '<span class="admin-feedback-tools">' +
      '<button type="button" class="btn btn--outline btn--sm" id="g-add-image">上传图片</button>' +
      '<button type="button" class="btn btn--outline btn--sm" id="g-add-pdf">上传 PDF</button>' +
      '<input type="file" id="g-image-files" accept="image/*" multiple hidden>' +
      '<input type="file" id="g-pdf-files" accept="application/pdf,.pdf" multiple hidden>' +
      '</span></div>' +
      '<textarea id="g-feedback" placeholder="例如：第一步的符号约定要写清楚；结论正确。">' +
      OEM.esc(draft ? draft.body : String(r.feedback || "").replace(/^<!-- teacher-feedback:withdrawn -->\n/, "")) + "</textarea>" +
      '<div class="admin-feedback-files" id="g-feedback-files"></div>' +
      '<p class="admin-meta" id="g-feedback-state">' +
      (String(r.feedback || '').indexOf(WITHDRAWN_FEEDBACK) === 0 ? '已撤回' :
        r.feedback || (r.feedback_attachments || []).length ? '前台已有发布版本' : '尚未发布') +
      ' · 保存草稿不会改变前台内容</p>' +
      '<div class="admin-actions">' +
      '<button type="button" class="btn btn--outline btn--sm" id="g-save">保存草稿</button>' +
      '<button type="button" class="btn btn--primary btn--sm" id="g-publish">发布批语</button>' +
      '<button type="button" class="btn btn--outline btn--sm" id="g-hide">撤回批语</button>' +
      '<button type="button" class="btn btn--quiet btn--sm" id="g-delete">删除批语</button>' +
      '<span class="admin-msg" id="g-msg"></span></div></div>';

    OEM.typeset();

    var note = function (text, tone) {
      var m = document.getElementById("g-msg");
      if (!m) return;
      m.textContent = text;
      if (tone) m.setAttribute("data-tone", tone);
      else m.removeAttribute("data-tone");
    };

    function renderFeedbackFiles() {
      var box = document.getElementById("g-feedback-files");
      if (!box) return;
      var all = feedbackFiles.map(function (f) { return { file: f, pending: false }; })
        .concat(pendingFeedbackFiles.map(function (f) {
          return { file: { name: f.name, size: fileSize(f.size) }, pending: true };
        }));
      box.innerHTML = all.map(function (item, index) {
        var link = item.file.url;
        var name = OEM.esc(item.file.name || "附件");
        return '<span class="admin-feedback-file">' +
          (link ? '<a href="' + OEM.escAttr(link) + '" target="_blank" rel="noopener">' +
            (/\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(item.file.name || "")
              ? '<img src="' + OEM.escAttr(link) + '" alt="" style="display:block;max-width:180px;max-height:120px;margin-bottom:6px">' : "") +
            name + '</a>' : name) +
          (item.file.size ? ' <small>' + OEM.esc(item.file.size) + '</small>' : "") +
          (item.pending ? ' <em>待上传</em>' : "") +
          '<button type="button" data-remove-feedback-file="' + index + '" aria-label="移除附件">×</button></span>';
      }).join("");
      box.querySelectorAll("[data-remove-feedback-file]").forEach(function (button) {
        button.addEventListener("click", function () {
          var index = Number(button.getAttribute("data-remove-feedback-file"));
          if (index < feedbackFiles.length) feedbackFiles.splice(index, 1);
          else pendingFeedbackFiles.splice(index - feedbackFiles.length, 1);
          renderFeedbackFiles();
        });
      });
    }

    function addFiles(list, kind) {
      Array.prototype.forEach.call(list || [], function (file) {
        var ok = kind === "image" ? /^image\//.test(file.type) :
          file.type === "application/pdf" || /\.pdf$/i.test(file.name);
        if (!ok) return;
        if (file.size > 12 * 1024 * 1024) {
          note(file.name + " 超过 12 MB，未加入。", "warn");
          return;
        }
        if (feedbackFiles.length + pendingFeedbackFiles.length >= 6) {
          note("每条批语最多上传 6 个附件。", "warn");
          return;
        }
        pendingFeedbackFiles.push(file);
      });
      renderFeedbackFiles();
    }

    renderFeedbackFiles();
    document.getElementById("g-add-image").addEventListener("click", function () {
      document.getElementById("g-image-files").click();
    });
    document.getElementById("g-add-pdf").addEventListener("click", function () {
      document.getElementById("g-pdf-files").click();
    });
    document.getElementById("g-image-files").addEventListener("change", function () {
      addFiles(this.files, "image"); this.value = "";
    });
    document.getElementById("g-pdf-files").addEventListener("change", function () {
      addFiles(this.files, "pdf"); this.value = "";
    });

    function persistFeedback(publish) {
      if (persistFeedback.busy) return;
      persistFeedback.busy = true;
      var grade = document.getElementById("g-grade").value;
      var feedback = document.getElementById("g-feedback").value;
      note(pendingFeedbackFiles.length ? "正在上传附件…" : "保存中…");
      Promise.all(pendingFeedbackFiles.map(function (file) {
        return uploadFeedbackFile(r.id, file);
      })).then(function (uploaded) {
        feedbackFiles = feedbackFiles.concat(uploaded);
        pendingFeedbackFiles = [];
        return saveDraft(r.id, feedback, feedbackFiles).then(function () {
          renderFeedbackFiles();
          if (!publish) return load();
          return save(r.id, {
          grade: grade,
          feedback: feedback,
          feedback_attachments: feedbackFiles,
          graded_at: grade || feedback || feedbackFiles.length ? new Date().toISOString() : null,
          });
        });
      })
        .then(function () {
          renderFeedbackFiles();
          note(publish ? "批语已发布。" : "草稿已保存，尚未发布。", "ok");
        })
        .catch(function (e) { renderFeedbackFiles(); note(e.message, "warn"); })
        .finally(function () { persistFeedback.busy = false; });
    }
    document.getElementById("g-save").addEventListener("click", function () {
      persistFeedback(false);
    });
    document.getElementById("g-publish").addEventListener("click", function () {
      persistFeedback(true);
    });

    document.getElementById("g-hide").addEventListener("click", function () {
      /* 不用 window.confirm：内置浏览器会把原生弹窗吞掉，点了没反应 */
      if (!twice(this, "确定撤回批语？")) return;
      note("处理中…");
      saveDraft(r.id, document.getElementById("g-feedback").value, feedbackFiles).then(function () { return save(r.id, {
        feedback: WITHDRAWN_FEEDBACK + document.getElementById("g-feedback").value,
        feedback_attachments: feedbackFiles,
      }); })
        .then(function () { note("批语已撤回，点击发布批语可重新发布。", "ok"); })
        .catch(function (e) { note(e.message, "warn"); });
    });

    document.getElementById("g-delete").addEventListener("click", function () {
      if (!twice(this, "确定删除批语？")) return;
      note("删除中…");
      saveDraft(r.id, "", []).then(function () { return save(r.id, { feedback: "", feedback_attachments: [] }); })
        .then(function () {
          feedbackFiles = []; pendingFeedbackFiles = [];
          document.getElementById("g-feedback").value = "";
          renderFeedbackFiles();
          note("批语已删除。", "ok");
        })
        .catch(function (e) { note(e.message, "warn"); });
    });
  }

  /* 两步确认：第一次点改成「确定…？」，第二次点才真的执行。
     比 window.confirm 可靠——有些内置浏览器直接屏蔽原生弹窗。 */
  function twice(button, confirmLabel) {
    if (button.getAttribute("data-confirm") === "1") {
      button.removeAttribute("data-confirm");
      button.textContent = button.getAttribute("data-label") || button.textContent;
      return true;
    }
    button.setAttribute("data-label", button.textContent);
    button.setAttribute("data-confirm", "1");
    button.textContent = confirmLabel;
    setTimeout(function () {
      if (button.getAttribute("data-confirm") === "1") {
        button.removeAttribute("data-confirm");
        button.textContent = button.getAttribute("data-label");
      }
    }, 6000);
    return false;
  }

  /* -------------------------------------------------------------- 入口 */

  function showPanel(show) {
    if (els["admin-login"]) els["admin-login"].hidden = show;
    if (els["admin-panel"]) els["admin-panel"].hidden = !show;
  }

  function enter() {
    var s = session();
    if (els["admin-who"]) {
      els["admin-who"].textContent = s && s.email ? "已登录：" + s.email : "";
    }
    showPanel(true);
    isTeacher().then(function (ok) {
      if (!ok) {
        clearTeacherFlag();
        if (els["admin-detail"]) {
          els["admin-detail"].innerHTML =
            '<div class="admin-empty"><strong>这个账号不在老师名单里</strong>' +
            "<p>请把 " +
            OEM.esc((s && s.email) || "这个邮箱") +
            " 加进数据库的 teachers 表（在 Supabase 的 SQL Editor 里跑一句 " +
            "<code>insert into public.teachers (email) values ('…');</code>）。</p></div>";
        }
        return;
      }
      markTeacher();
      load().catch(function (e) {
        if (els["admin-detail"]) {
          els["admin-detail"].innerHTML =
            '<div class="admin-empty">' + OEM.esc(e.message) + "</div>";
        }
      });
    });
  }

  if (els["admin-signin"]) {
    els["admin-signin"].addEventListener("click", function () {
      var email = (els["admin-email"].value || "").trim();
      var pwd = els["admin-password"].value || "";
      if (!email || !pwd) {
        msg("请填写邮箱和密码。", "warn");
        return;
      }
      msg("登录中…");
      els["admin-signin"].disabled = true;
      login(email, pwd)
        .then(function () {
          msg("");
          enter();
        })
        .catch(function (e) {
          var m = String((e && e.message) || "");
          msg(
            /invalid|credential/i.test(m)
              ? "邮箱或密码不对。如果刚创建账号，请先在邮件里点确认链接。"
              : /fetch|network|load failed/i.test(m)
                ? "连不上服务器。检查一下网络，或者稍后再试。"
                : "登录失败：" + m,
            "warn",
          );
        })
        .then(function () {
          els["admin-signin"].disabled = false;
        });
    });
    els["admin-password"].addEventListener("keydown", function (e) {
      if (e.key === "Enter") els["admin-signin"].click();
    });
  }

  if (els["admin-signout"]) {
    els["admin-signout"].addEventListener("click", function () {
      clearSession();
      clearTeacherFlag();
      rows = [];
      current = null;
      showPanel(false);
      msg("");
    });
  }

  if (els["admin-list"]) {
    els["admin-list"].addEventListener("click", function (e) {
      var btn = e.target.closest("[data-id]");
      if (btn) open(btn.getAttribute("data-id"));
    });
  }
  if (els["admin-search"]) els["admin-search"].addEventListener("input", renderList);
  if (els["admin-status"]) els["admin-status"].addEventListener("change", renderList);
  if (els["admin-reload"]) {
    els["admin-reload"].addEventListener("click", function () {
      load().catch(function (e) {
        if (els["admin-detail"]) {
          els["admin-detail"].innerHTML = '<div class="admin-empty">' + OEM.esc(e.message) + "</div>";
        }
      });
    });
  }

  if (!BASE || !KEY) {
    msg("这个站点还没有配置接收服务器。", "warn");
    return;
  }

  /* 先把题库拉下来，批改时才看得到题面 */
  var questionsReady = loadQuestions();

  if (session()) enter();
  else showPanel(false);

  /* 题库到位后，如果正开着某条作业而题面还没显示，重画一次 */
  questionsReady.then(function () {
    if (current && document.querySelector("#admin-detail .admin-question[data-pending]")) {
      open(current.id);
    }
  });
})();
