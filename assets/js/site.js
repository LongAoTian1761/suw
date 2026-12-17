/* Open Economy Macroeconomics — Solutions
   Client runtime: mini-markdown, answer rendering, search, submission flow. */
(function () {
  "use strict";

  var ROOT = (window.SITE_ROOT || ".").replace(/\/$/, "");
  var CONFIG = window.SITE_CONFIG || {};
  var STORE_KEY = "oem-submissions-v1";
  var VOTE_KEY = "oem-helpful-v1";

  function url(path) {
    return (ROOT ? ROOT + "/" : "") + path.replace(/^\//, "");
  }

  /* ------------------------------------------------------------ escaping */

  function esc(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function escAttr(s) {
    return esc(s).replace(/'/g, "&#39;");
  }

  /* --------------------------------------------------- mini markdown --- */

  var MATH_RE = /(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^$\n]*?\$)/g;

  /* 页面内容里出现过公式吗？决定要不要下载公式引擎。 */
  var sawMath = false;

  /* A literal dollar sign (currency, not math) is written `\$` in the source.
     It cannot be left as a bare "$" in the DOM: MathJax would pair it with the
     next one and typeset the text in between as a formula. Wrapping it in an
     element that MathJax is told to skip keeps it visible and copyable. */
  var DOLLAR = "\u0000U\u0000";
  var DOLLAR_HTML = '<x-usd aria-hidden="false">$</x-usd>';

  function protectDollars(text) {
    return text.split("\\$").join(DOLLAR);
  }

  function restoreDollars(html) {
    return html.split(DOLLAR).join(DOLLAR_HTML);
  }

  function extractMath(escaped, store) {
    return escaped.replace(MATH_RE, function (m) {
      store.push(m);
      return "\u0000M" + (store.length - 1) + "\u0000";
    });
  }

  function restoreMath(html, store) {
    return html.replace(/\u0000M(\d+)\u0000/g, function (_, i) {
      return store[Number(i)];
    });
  }

  function safeMarkdownUrl(value) {
    var decoded = value.replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi, function (_, hex, decimal) {
      var code = parseInt(hex || decimal, hex ? 16 : 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }).replace(/&colon;/gi, ":").replace(/&(?:tab|newline);/gi, "").replace(/[\u0000-\u0020\u007f]/g, "");
    return !/^[a-z][a-z0-9+.-]*:/i.test(decoded) || /^https?:/i.test(decoded);
  }

  function inline(text) {
    return text
      .replace(/`([^`]+)`/g, function (_, c) {
        return "<code>" + c + "</code>";
      })
      .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function (_, alt, src) {
        if (!safeMarkdownUrl(src)) return alt;
        return '<img src="' + src + '" alt="' + alt + '" loading="lazy">';
      })
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (_, label, href) {
        if (!safeMarkdownUrl(href)) return label;
        return '<a href="' + href + '">' + label + "</a>";
      })
      .replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>")
      .replace(/(^|[\s(])_([^_\n]+)_/g, "$1<em>$2</em>");
  }

  /* Converts a markdown subset (plus LaTeX) to HTML. */
  function md(src) {
    if (!src) return "";
    var store = [];
    var text = protectDollars(esc(src).replace(/\r\n/g, "\n"));
    text = extractMath(text, store);
    /* 这一段内容里真的有公式 —— 记下来，好让 typeset() 决定要不要去下载 MathJax */
    if (store.length) sawMath = true;
    var lines = text.split("\n");
    var out = [];
    var para = [];
    var list = null;

    function flushPara() {
      if (para.length) {
        out.push("<p>" + inline(para.join(" ")) + "</p>");
        para = [];
      }
    }
    function flushList() {
      if (list) {
        var start =
          list.type === "ol" && list.start > 1 ? ' start="' + list.start + '"' : "";
        out.push(
          "<" +
            list.type +
            start +
            ">" +
            list.items
              .map(function (t) {
                return "<li>" + inline(t) + "</li>";
              })
              .join("") +
            "</" +
            list.type +
            ">",
        );
        list = null;
      }
    }
    function flushAll() {
      flushPara();
      flushList();
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var trimmed = line.trim();

      if (/^\u0000M\d+\u0000$/.test(trimmed)) {
        flushAll();
        out.push("<p>" + trimmed + "</p>");
        continue;
      }
      if (!trimmed) {
        flushAll();
        continue;
      }
      if (/^(```|~~~)/.test(trimmed)) {
        flushAll();
        var fence = trimmed.slice(0, 3);
        var code = [];
        i++;
        while (i < lines.length && lines[i].trim().indexOf(fence) !== 0) {
          code.push(lines[i]);
          i++;
        }
        out.push("<pre><code>" + code.join("\n") + "</code></pre>");
        continue;
      }
      var h = trimmed.match(/^(#{1,4})\s+(.*)$/);
      if (h) {
        flushAll();
        var lvl = Math.min(h[1].length + 2, 6);
        out.push("<h" + lvl + ">" + inline(h[2]) + "</h" + lvl + ">");
        continue;
      }
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        flushAll();
        out.push("<hr>");
        continue;
      }
      var ul = line.match(/^\s*[-*+]\s+(.*)$/);
      var ol = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
      if (ul || ol) {
        flushPara();
        var type = ul ? "ul" : "ol";
        /* A blank line or a display equation can split one ordered list into
           two <ol> elements; keep the original numbering across the gap. */
        var start = ol ? Number(ol[1]) : 1;
        if (!list || list.type !== type) {
          flushList();
          list = { type: type, items: [], start: start };
        }
        list.items.push(ul ? ul[1] : ol[2]);
        continue;
      }
      var bq = line.match(/^\s*&gt;\s?(.*)$/);
      if (bq) {
        flushAll();
        out.push("<blockquote><p>" + inline(bq[1]) + "</p></blockquote>");
        continue;
      }
      /* Lazy continuation: prose lines that follow a list item without a blank
         line belong to that item. Without this the item's own text is emitted
         as separate paragraphs and ends up above the list. */
      if (list && list.items.length) {
        list.items[list.items.length - 1] += " " + trimmed;
        continue;
      }
      para.push(trimmed);
    }
    flushAll();
    return restoreDollars(restoreMath(out.join("\n"), store));
  }

  /* ------------------------------------------------------------ typeset */

  var typesetTimer = null;
  var mathLoading = null;

  /* MathJax 压缩后也有 670 KB，占首屏下载量的 95%。
     首页、章节页这类没有公式的页面不该为它付出代价，
     所以改成「页面上真的出现公式了才去下载」。
     sawMath 由 md() 在解析到 $...$ 时置位，比正则扫 HTML 更准
     （页面里的货币符号 $ 不会误判）。 */
  function ensureMathJax() {
    if (window.MathJax && window.MathJax.typesetPromise) return Promise.resolve(true);
    if (!sawMath) return Promise.resolve(false);
    if (mathLoading) return mathLoading;
    mathLoading = new Promise(function (resolve) {
      var s = document.createElement("script");
      s.src = url("assets/vendor/tex-svg.js");
      s.async = true;
      s.onload = function () {
        resolve(true);
      };
      s.onerror = function () {
        mathLoading = null;
        resolve(false);
      };
      document.head.appendChild(s);
    });
    return mathLoading;
  }

  function typeset() {
    clearTimeout(typesetTimer);
    typesetTimer = setTimeout(function () {
      ensureMathJax().then(function (ok) {
        if (ok && window.MathJax && window.MathJax.typesetPromise) {
          window.MathJax.typesetPromise().catch(function () {});
        }
      });
    }, 60);
  }

  /* ------------------------------------------------------------- icons */

  var ICONS = {
    arrowLeft:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3 5 8l5 5"/></svg>',
    file:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 1.5H4.5A1.5 1.5 0 0 0 3 3v10A1.5 1.5 0 0 0 4.5 14.5h7A1.5 1.5 0 0 0 13 13V5.5L9 1.5Z"/><path d="M9 1.5V5.5H13"/></svg>',
    thumb:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 14V6.5l2.6-4.6a1.2 1.2 0 0 1 2.2.9L9.2 6h3.4a1.3 1.3 0 0 1 1.3 1.6l-1.3 5.3a1.5 1.5 0 0 1-1.5 1.1H5Z"/><path d="M5 14H2.5V6.5H5"/></svg>',
    upload:
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 11V2.5"/><path d="M4.5 6 8 2.5 11.5 6"/><path d="M2.5 11v1.5A1.5 1.5 0 0 0 4 14h8a1.5 1.5 0 0 0 1.5-1.5V11"/></svg>',
  };

  /* -------------------------------------------------------------- data  */

  function inlineData(id) {
    var el = document.getElementById(id);
    if (!el) return null;
    try {
      return JSON.parse(el.textContent);
    } catch (e) {
      return null;
    }
  }

  /* Prefers freshly built data/answers.json; falls back to the copy baked
     into the page so the site also works when opened from the filesystem. */
  function loadAnswers() {
    return fetch(url("data/answers.json"), { cache: "no-cache" })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .catch(function () {
        return inlineData("answers-data") || { updated: "", answers: [] };
      });
  }

  function mergeLocal(all) {
    /* With a server configured, the server is the source of truth; older local
       drafts would only show up as stale duplicates. */
    if (window.OEMBackend && window.OEMBackend.supabaseReady) return all;
    var mine = readLocal();
    if (!mine.length) return all;
    var ids = {};
    all.forEach(function (a) {
      ids[a.id] = true;
    });
    var extra = mine.filter(function (a) {
      return !ids[a.id];
    });
    return all.concat(extra);
  }

  function readLocal() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      var list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }

  function writeLocal(list) {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(list));
      return true;
    } catch (e) {
      return false;
    }
  }

  function readVotes() {
    try {
      var raw = localStorage.getItem(VOTE_KEY);
      var v = raw ? JSON.parse(raw) : {};
      return v && typeof v === "object" ? v : {};
    } catch (e) {
      return {};
    }
  }

  function writeVotes(v) {
    try {
      localStorage.setItem(VOTE_KEY, JSON.stringify(v));
    } catch (e) {}
  }

  /* ---------------------------------------------------------- fragments */

  var STATUS = {
    verified: { label: "精选解答", cls: "tag--official" },
    peer: { label: "同学解答", cls: "tag--peer" },
    pending: { label: "待审核", cls: "" },
    alternative: { label: "另一种思路", cls: "tag--peer" },
    withdrawn: { label: "已撤回", cls: "" },
  };

  /* 自己撤回的作业不出现在公开页面上，只在「我的提交」里可见。 */
  function visible(list) {
    return list.filter(function (a) {
      return a.status !== "withdrawn";
    });
  }

  function statusOf(a) {
    return STATUS[a.status] || STATUS.peer;
  }

  function attachmentList(files) {
    if (!files || !files.length) return "";
    var figures = [];
    var chips = [];
    files.forEach(function (f) {
      /* 草稿还没有上传后的链接，只能显示成标签。 */
      if (!fileUrl(f)) {
        chips.push(fileChip(f));
        return;
      }
      /* 图片（作图题的图表、手写推导的照片）和 PDF 直接在解答里显示出来，
         其余文件仍然给一个下载链接。 */
      if (isImageFile(f)) figures.push(figureBlock(f));
      else if (isPdfFile(f)) figures.push(pdfBlock(f));
      else chips.push(fileChip(f));
    });
    var html = "";
    if (figures.length) {
      html += '<div class="answer-figures">' + figures.join("") + "</div>";
    }
    if (chips.length) {
      html += '<ul class="attachments">' + chips.join("") + "</ul>";
    }
    return html;
  }

  /* ------------------------------------------------------- attachments */

  var IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
  var PDF_EXT_RE = /\.pdf$/i;

  /* 附件是不是图片？看文件名，必要时回退到链接路径。 */
  function isImageFile(f) {
    if (!f) return false;
    var name = String(f.name || "");
    var link = String(f.url || "")
      .split("?")[0]
      .split("#")[0];
    return IMAGE_EXT_RE.test(name) || IMAGE_EXT_RE.test(link);
  }

  function isPdfFile(f) {
    if (!f) return false;
    var name = String(f.name || "");
    var link = String(f.url || "")
      .split("?")[0]
      .split("#")[0];
    return PDF_EXT_RE.test(name) || PDF_EXT_RE.test(link);
  }

  /* 上传后的绝对链接；草稿返回空串。 */
  function fileUrl(f) {
    var raw = (f && f.url) || "";
    return raw ? (/^https?:/.test(raw) ? raw : url(raw)) : "";
  }

  function fileChip(f) {
    var href = fileUrl(f);
    var inner =
      ICONS.file +
      "<span>" +
      esc(f.name) +
      "</span>" +
      (f.size ? "<small>" + esc(f.size) + "</small>" : "");
    /* A draft kept in this browser has no uploaded file behind it yet,
       so render a plain chip instead of a dead link. */
    if (!href) {
      return '<li><span class="chip">' + inner + "</span></li>";
    }
    return (
      '<li><a href="' +
      escAttr(href) +
      '" target="_blank" rel="noopener">' +
      inner +
      "</a></li>"
    );
  }

  function figureBlock(f) {
    var href = fileUrl(f);
    var name = f.name || "解答图片";
    return (
      '<figure class="answer-figure">' +
      '<a class="answer-figure__link" href="' +
      escAttr(href) +
      '" target="_blank" rel="noopener">' +
      '<img src="' +
      escAttr(href) +
      '" alt="' +
      escAttr(name) +
      '" loading="lazy" decoding="async">' +
      "</a>" +
      '<figcaption class="answer-figure__caption">' +
      '<a class="answer-figure__name" href="' +
      escAttr(href) +
      '" target="_blank" rel="noopener">' +
      esc(name) +
      "</a>" +
      (f.size ? "<small>" + esc(f.size) + "</small>" : "") +
      '<span class="answer-figure__hint">点击看原图</span>' +
      "</figcaption>" +
      "</figure>"
    );
  }

  /* ------------------------------------------- 正文里引用的本地图片 --- */

  /* PDF 也直接嵌在解答里显示（浏览器自带的阅读器），下面留一个链接兜底。 */
  function pdfBlock(f) {
    var href = fileUrl(f);
    var name = f.name || "附件 PDF";
    return (
      '<figure class="answer-figure answer-figure--pdf">' +
      '<div class="answer-pdf__box">' +
      '<p class="answer-pdf__state">正在加载 PDF 预览…</p>' +
      '<iframe class="answer-pdf" data-pdf-src="' +
      escAttr(href) +
      '" title="' +
      escAttr(name) +
      '"></iframe>' +
      "</div>" +
      '<details class="answer-pdf__mobile" data-mobile-pdf="' + escAttr(href) + '">' +
      '<summary>展开 PDF 预览</summary>' +
      '<p class="answer-pdf__state" role="status"></p>' +
      '<div class="answer-pdf__pages"></div></details>' +
      '<figcaption class="answer-figure__caption">' +
      '<a class="answer-figure__name" href="' +
      escAttr(href) +
      '" target="_blank" rel="noopener">' +
      esc(name) +
      "</a>" +
      (f.size ? "<small>" + esc(f.size) + "</small>" : "") +
      '<a class="answer-figure__hint answer-pdf__open" href="' +
      escAttr(href) +
      '" target="_blank" rel="noopener">打开完整 PDF</a>' +
      "</figcaption>" +
      "</figure>"
    );
  }

  /* 取路径里的文件名：fig.png、./图/fig.png、C:\x\fig.png 都得到 fig.png */
  function baseName(p) {
    return String(p || "")
      .split("?")[0]
      .split("#")[0]
      .replace(/\\/g, "/")
      .split("/")
      .pop();
  }

  /* 很多人是把本地写好的 Markdown 整段粘进来的，里面会有
     ![说明](fig_1_11.png) 这种本机路径。网站当然拿不到那个文件，
     但只要附件里有一份同名文件，就把它换成附件上传后的地址。
     （只用文件名匹配，不看目录，所以「数据/fig.png」也能对上「fig.png」。） */
  function resolveBodyImages(html, files) {
    if (!files || !files.length) return html;
    var byName = {};
    files.forEach(function (f) {
      var link = fileUrl(f);
      var key = baseName(f.name).toLowerCase();
      if (link && key && !byName[key]) byName[key] = link;
    });
    return html.replace(/<img\s+src="([^"]*)"([^>]*)>/g, function (tag, src, rest) {
      if (/^(https?:|data:)/i.test(src)) return tag;
      var hit = byName[baseName(src).toLowerCase()];
      if (!hit) return tag;
      return '<img src="' + escAttr(hit) + '"' + rest + ">";
    });
  }

  /* 解答正文 → HTML（顺带把能对上附件的图片补上真实地址） */
  function bodyHtml(body, files) {
    return resolveBodyImages(md(body), files);
  }

  /* ------------------------------------------------- 媒体加载与兜底 --- */

  /* PDF 直接用 <iframe src=对象地址> 有个坑：浏览器只看服务器返回的
     content-type。要是对象被存成 application/octet-stream，浏览器就会当成
     下载文件，内嵌框里什么也画不出来（只剩我们自己设的底色）。
     所以这里先把文件抓成 Blob，再按 application/pdf 重新包一层给浏览器，
     这样服务器那边存的类型不对也能正常预览。抓不动就退回直接嵌。 */
  var mobilePdfLibrary;
  document.addEventListener("toggle", async function (event) {
    var panel = event.target;
    if (!panel.matches || !panel.matches("[data-mobile-pdf]") || !panel.open ||
        panel.dataset.loaded || !panel.getClientRects().length) return;
    panel.dataset.loaded = "true";
    var status = panel.querySelector("[role=status]");
    var pages = panel.querySelector(".answer-pdf__pages");
    status.textContent = "正在加载 PDF 预览…";
    var task;
    try {
      var base = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/";
      if (!mobilePdfLibrary) {
        mobilePdfLibrary = import(base + "pdf.min.mjs").catch(function (error) {
          mobilePdfLibrary = null;
          throw error;
        });
      }
      var lib = await mobilePdfLibrary;
      lib.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
      task = lib.getDocument({ url: panel.dataset.mobilePdf, isEvalSupported: false });
      var pdf = await task.promise;
      var width = Math.max(320, Math.min(860, pages.clientWidth || panel.clientWidth));
      var ratio = Math.min(window.devicePixelRatio || 1, 2);
      for (var i = 1; i <= pdf.numPages; i++) {
        if (!panel.isConnected) return;
        status.textContent = "正在加载第 " + i + " / " + pdf.numPages + " 页…";
        var page = await pdf.getPage(i);
        var viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
        var canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width * ratio);
        canvas.height = Math.ceil(viewport.height * ratio);
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", "PDF 第 " + i + " 页，共 " + pdf.numPages + " 页");
        await page.render({
          canvasContext: canvas.getContext("2d"),
          viewport: viewport,
          transform: [ratio, 0, 0, ratio, 0, 0],
        }).promise;
        pages.appendChild(canvas);
        page.cleanup();
      }
      status.textContent = "共 " + pdf.numPages + " 页";
    } catch (error) {
      delete panel.dataset.loaded;
      pages.replaceChildren();
      status.textContent = "预览未能加载，可重新展开，或点下方「打开完整 PDF」。";
    } finally {
      if (task) await task.destroy().catch(function () {});
    }
  }, true);

  function loadPdf(frame) {
    if (window.matchMedia("(max-width: 860px), (hover: none) and (pointer: coarse)").matches) return;
    var src = frame.getAttribute("data-pdf-src");
    frame.removeAttribute("data-pdf-src");
    if (!src) return;

    var box = frame.closest(".answer-figure");
    var state = box && box.querySelector(".answer-pdf__state");

    function direct(note) {
      /* 交给浏览器自己处理：服务器类型对的话这里就是能显示的 */
      frame.src = src;
      if (state) state.textContent = note;
    }

    if (!window.fetch || !window.Blob || !URL.createObjectURL) {
      direct("");
      return;
    }

    var settled = false;
    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      direct("PDF 预览加载较慢，可以先点下面的文件名在新窗口打开");
    }, 20000);

    fetch(src)
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.blob();
      })
      .then(function (blob) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        var typed = new Blob([blob], { type: "application/pdf" });
        var objUrl = URL.createObjectURL(typed);
        keepObjectUrl(objUrl);
        frame.src = objUrl;
        if (state) state.remove();
      })
      .catch(function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        direct("点下面的文件名在新窗口打开");
      });
  }

  /* 图片真加载失败时，再补一句到底是哪种失败：
     服务器上找不到（404）、文件读不出来、还是网络/权限问题。
     注意不能给"还没轮到加载"的图片定时限——图片是懒加载的，
     视口外的图本来就还没开始请求，那样会误判成加载失败。 */
  function explainImageError(src, done) {
    if (!src || !window.fetch) return;
    fetch(src, { method: "GET", headers: { Range: "bytes=0-0" } })
      .then(function (res) {
        done(
          res.ok
            ? "图片文件在服务器上读不出来，点文件名打开原文件"
            : "图片在服务器上找不到（HTTP " + res.status + "），点文件名核对",
        );
      })
      .catch(function () {
        done("图片取不到（网络或权限问题），点文件名打开原文件");
      });
  }

  var objectUrls = [];
  function keepObjectUrl(u) {
    objectUrls.push(u);
  }
  window.addEventListener("beforeunload", function () {
    objectUrls.forEach(function (u) {
      try {
        URL.revokeObjectURL(u);
      } catch (e) {
        /* 忽略 */
      }
    });
  });

  /* 渲染好的 HTML 里凡是还没初始化的媒体都处理一遍 */
  function hydrateMedia(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var frames = scope.querySelectorAll("iframe[data-pdf-src]");
    for (var i = 0; i < frames.length; i++) loadPdf(frames[i]);
  }

  /* 页面任何位置插入新内容（答案列表、我的提交、老师批改页）都会自动接上 */
  var hydrateQueued = false;
  function scheduleHydrate() {
    if (hydrateQueued) return;
    hydrateQueued = true;
    setTimeout(function () {
      hydrateQueued = false;
      hydrateMedia(document);
    }, 60);
  }

  if (window.MutationObserver && document.documentElement) {
    new MutationObserver(scheduleHydrate).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  function answerCard(a, opts) {
    opts = opts || {};
    var st = statusOf(a);
    var votes = readVotes();
    var voted = !!votes[a.id];
    var count = (Number(a.helpful) || 0) + (voted ? 1 : 0);
    var head =
      '<div class="answer-card__head">' +
      '<span class="answer-card__author">' +
      esc(a.author || "匿名同学") +
      "</span>" +
      /* 班级 / 学号只在自己这台设备上回显，不对外公开 */
      (a.mine && a.authorNote
        ? '<span class="answer-card__when">' + esc(a.authorNote) + "</span>"
        : "") +
      '<span class="answer-card__when">' +
      esc(a.date || "") +
      "</span>" +
      /* 题号紧跟在日期后面：在「全部答案」这种把各章混在一起排的列表里，
         一眼要先看出这是哪道题。习题页本身按题分组，用 hideExercise 关掉。 */
      (!opts.hideExercise && a.exercise
        ? '<span class="tag tag--count">' +
          esc(a.exerciseLabel || "习题 " + a.exercise) +
          "</span>"
        : "") +
      (a.mine ? '<span class="tag tag--mine">我的</span>' : "") +
      "</div>";

    return (
      '<article class="answer-card answer-card--' +
      esc(a.status || "peer") +
      '" id="' +
      escAttr(a.id) +
      '"' +
      (a.exercise ? ' data-exercise="' + escAttr(a.exercise) + '"' : "") +
      ">" +
      head +
      (a.title ? '<h3 class="answer-card__title">' + esc(a.title) + "</h3>" : "") +
      ((a.attachments || []).some(isPdfFile)
        ? '<p class="answer-translation__pending">PDF 附件译文暂未提供</p>'
        : a.translation
          ? '<div class="answer-translation__toolbar"><button type="button" class="btn btn--outline" data-toggle-answer-translation aria-pressed="false">查看译文</button></div>'
          : "") +
      '<div class="answer-card__body" data-answer-original>' +
      bodyHtml(a.body, a.attachments) +
      "</div>" +
      (a.translation && !(a.attachments || []).some(isPdfFile)
        ? '<div class="answer-card__body answer-translation" data-answer-translated hidden lang="' +
          (a.translation.target_lang === "en" ? "en" : "zh") +
          '">' + bodyHtml(a.translation.body, a.attachments) + "</div>"
        : "") +
      attachmentList(a.attachments) +
      (a.feedback || (a.feedbackAttachments && a.feedbackAttachments.length)
        ? '<div class="feedback">' +
          '<span class="feedback__label">教师批语</span>' +
          (a.feedback ? '<div class="feedback__body">' + md(a.feedback) + "</div>" : "") +
          '<div class="feedback__attachments">' + attachmentList(a.feedbackAttachments) + "</div>" +
          "</div>"
        : "") +
      '<div class="answer-card__foot">' +
      '<span class="tag ' +
      st.cls +
      '">' +
      st.label +
      "</span>" +
      (a.tags && a.tags.length
        ? '<span class="answer-card__tags">' +
          a.tags
            .map(function (t) {
              return '<span class="tag tag--muted">' + esc(t) + "</span>";
            })
            .join("") +
          "</span>"
        : "") +
      (a.mine && a.grade
        ? '<span class="tag tag--grade">等级 ' + esc(a.grade) + "</span>"
        : "") +
      '<button type="button" class="helpful" data-vote="' +
      escAttr(a.id) +
      '" data-voted="' +
      (voted ? "true" : "false") +
      '" aria-pressed="' +
      (voted ? "true" : "false") +
      '">' +
      ICONS.thumb +
      "<span>有帮助 " +
      count +
      "</span></button>" +
      "</div>" +
      "</article>"
    );
  }

  /* ------------------------------------------------------------ render  */

  function renderExercise(payload) {
    var host = document.querySelector("[data-answers-for]");
    if (!host) return;
    var id = host.getAttribute("data-answers-for");
    var list = visible(
      (payload.answers || []).filter(function (a) {
        return String(a.exercise) === String(id);
      }),
    );
    var countEl = document.querySelector("[data-answer-count]");
    if (countEl) countEl.textContent = list.length ? String(list.length) : "";

    if (!list.length) {
      host.innerHTML =
        '<div class="empty-state">' +
        "<h3>还没有同学提交这道题的解答</h3>" +
        "<p>你可以成为第一个。上传的解答经教师确认后会展现在这里。</p>" +
        '<a class="btn btn--primary btn--sm" href="' +
        url("submit.html?exercise=" + encodeURIComponent(id)) +
        '">' +
        ICONS.upload +
        " 上传我的答案</a>" +
        "</div>";
      return;
    }

    list.sort(function (a, b) {
      var rank = { verified: 0, alternative: 1, peer: 1, pending: 2 };
      var ra = rank[a.status] === undefined ? 1 : rank[a.status];
      var rb = rank[b.status] === undefined ? 1 : rank[b.status];
      if (ra !== rb) return ra - rb;
      return String(b.date || "").localeCompare(String(a.date || ""));
    });
    host.innerHTML = list.map(function (a) {
      return answerCard(a, { hideExercise: true });
    }).join("");
  }

  function renderRecent(payload) {
    var host = document.querySelector("[data-recent-answers]");
    if (!host) return;
    var list = visible(payload.answers || []).slice().sort(function (a, b) {
      return String(b.date || "").localeCompare(String(a.date || ""));
    });
    var limit = Number(host.getAttribute("data-limit")) || 4;
    list = list.slice(0, limit);
    if (!list.length) {
      host.innerHTML =
        '<div class="empty-state"><p>还没有收录任何同学答案。</p></div>';
      return;
    }
    host.innerHTML = list
      .map(function (a) {
        return answerCard(a, { hideExercise: false });
      })
      .join("");
  }

  function renderWall(payload) {
    var host = document.querySelector("[data-answer-wall]");
    if (!host) return;
    var searchEl = document.getElementById("wall-search");
    var chapterEl = document.getElementById("wall-chapter");
    var statusEl = document.getElementById("wall-status");
    var countEl = document.getElementById("wall-count");
    var all = (payload.answers || []).slice();
    all = visible(all);

    function apply() {
      var q = (searchEl && searchEl.value ? searchEl.value : "").trim().toLowerCase();
      var ch = chapterEl ? chapterEl.value : "";
      var st = statusEl ? statusEl.value : "";
      var list = all.filter(function (a) {
        if (ch && String(a.exercise || "").split(".")[0] !== ch) return false;
        if (st && a.status !== st) return false;
        if (!q) return true;
        return (
          String(a.exercise || "") +
          " " +
          (a.title || "") +
          " " +
          (a.author || "") +
          " " +
          (a.body || "") +
          " " +
          (a.tags || []).join(" ")
        )
          .toLowerCase()
          .indexOf(q) !== -1;
      });
      list.sort(function (a, b) {
        return String(b.date || "").localeCompare(String(a.date || ""));
      });
      if (countEl) countEl.textContent = list.length + " / " + all.length + " 条";
      host.innerHTML = list.length
        ? list
            .map(function (a) {
              return answerCard(a, {});
            })
            .join("")
        : '<div class="empty-state"><h3>没有匹配的答案</h3><p>试试换一个关键词，或清除筛选条件。</p></div>';
      typeset();
    }

    [searchEl, chapterEl, statusEl].forEach(function (el) {
      if (el && !el.dataset.wallBound) {
        el.dataset.wallBound = "1";
        el.addEventListener("input", apply);
        el.addEventListener("change", apply);
      }
    });
    apply();
  }

  /* ------------------------------------------------------------ search  */

  function initSearch() {
    var input = document.getElementById("site-search");
    var panel = document.getElementById("site-search-results");
    if (!input || !panel) return;
    var index = Array.isArray(window.SEARCH_INDEX) ? window.SEARCH_INDEX : [];
    var active = -1;

    function close() {
      panel.setAttribute("data-open", "false");
      active = -1;
    }

    function run() {
      var q = input.value.trim().toLowerCase();
      if (q.length < 1) {
        close();
        return;
      }
      var tokens = q.split(/\s+/);
      var hits = index
        .map(function (item) {
          var hay = (item.t + " " + item.k + " " + (item.c || "")).toLowerCase();
          var score = 0;
          for (var i = 0; i < tokens.length; i++) {
            var pos = hay.indexOf(tokens[i]);
            if (pos === -1) return null;
            score += pos === 0 ? 4 : 1;
          }
          return { item: item, score: score };
        })
        .filter(Boolean)
        .sort(function (a, b) {
          return b.score - a.score;
        })
        .slice(0, 24);

      if (!hits.length) {
        panel.innerHTML = '<div class="search-results__empty">没有找到匹配的习题或解答。</div>';
      } else {
        panel.innerHTML = hits
          .map(function (h) {
            return (
              '<a class="search-results__item" href="' +
              escAttr(url(h.item.u)) +
              '"><b>' +
              esc(h.item.t) +
              "</b><small>" +
              esc(h.item.c || "") +
              "</small></a>"
            );
          })
          .join("");
      }
      panel.setAttribute("data-open", "true");
      active = -1;
    }

    input.addEventListener("input", run);
    input.addEventListener("focus", run);
    input.addEventListener("keydown", function (e) {
      var items = panel.querySelectorAll(".search-results__item");
      if (e.key === "Escape") {
        input.value = "";
        close();
        return;
      }
      if (!items.length) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        active += e.key === "ArrowDown" ? 1 : -1;
        if (active < 0) active = items.length - 1;
        if (active >= items.length) active = 0;
        for (var i = 0; i < items.length; i++) {
          items[i].setAttribute("data-active", i === active ? "true" : "false");
        }
        items[active].scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter" && active >= 0) {
        e.preventDefault();
        window.location.href = items[active].getAttribute("href");
      }
    });
    document.addEventListener("click", function (e) {
      if (!panel.contains(e.target) && e.target !== input) close();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "/" && document.activeElement !== input) {
        e.preventDefault();
        input.focus();
      }
    });
  }

  /* -------------------------------------------------------- nav toggle  */

  function initNav() {
    var toggle = document.getElementById("nav-toggle");
    var nav = document.getElementById("site-nav");
    if (!toggle || !nav) return;
    toggle.addEventListener("click", function () {
      var open = nav.getAttribute("data-open") === "true";
      nav.setAttribute("data-open", open ? "false" : "true");
      toggle.setAttribute("aria-expanded", open ? "false" : "true");
    });
  }

  /* ------------------------------------------------------------- votes  */

  document.addEventListener("click", function (e) {
    var btn = e.target.closest ? e.target.closest("[data-vote]") : null;
    if (!btn) return;
    var id = btn.getAttribute("data-vote");
    var votes = readVotes();
    var nowVoted = !votes[id];
    if (nowVoted) votes[id] = 1;
    else delete votes[id];
    writeVotes(votes);
    btn.setAttribute("data-voted", nowVoted ? "true" : "false");
    btn.setAttribute("aria-pressed", nowVoted ? "true" : "false");
    var label = btn.querySelector("span");
    if (label) {
      var m = label.textContent.match(/(\d+)/);
      var n = m ? Number(m[1]) : 0;
      label.textContent = "有帮助 " + (nowVoted ? n + 1 : Math.max(0, n - 1));
    }
  });

  /* -------------------------------------------------------------- boot  */

  /* 在这台设备上登录过批改台的老师，导航栏会自动多一个「批改台」入口。
     标记是登录成功时由 admin.js 写进本机 localStorage 的，学生看不到。 */
  function initTeacherLink() {
    var flagged = false;
    try {
      flagged = localStorage.getItem("oem-teacher-device") === "1";
    } catch (e) {
      return;
    }
    if (!flagged) return;
    if (/(^|\/)admin\.html$/.test(location.pathname)) return; /* 已在批改页 */
    var nav = document.getElementById("site-nav");
    if (!nav || nav.querySelector("[data-teacher-link]")) return;
    var a = document.createElement("a");
    a.className = "nav__link nav__link--teacher";
    a.setAttribute("data-teacher-link", "1");
    a.href = url("admin.html");
    a.textContent = "批改台";
    nav.appendChild(a);
  }

  /* Problem statements and reference solutions are shipped as escaped
     markdown inside the HTML, so the same renderer handles them. */
  function renderMarkdownBlocks() {
    var nodes = document.querySelectorAll("[data-md]");
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.getAttribute("data-md-done") === "true") continue;
      var raw = el.textContent;
      if (!raw || !raw.trim()) continue;
      el.innerHTML = md(raw);
      el.setAttribute("data-md-done", "true");
    }
  }

  function boot() {
    initNav();
    initTeacherLink();
    initSearch();
    markStatsPending();
    loadAnswers().then(function (payload) {
      payload.answers = mergeLocal(payload.answers || []);
      renderAll(payload);

      /* Answers published on the server arrive a moment later; re-render so
         the page is useful immediately without waiting on the network. */
      var backend = window.OEMBackend;
      if (!backend || !backend.supabaseReady) {
        cloudSettled = true;
        return;
      }
      /* Ask for the public answers and — in parallel — for everything this
         device submitted, so the author sees their own private grade. */
      Promise.all([backend.fetchApproved(), backend.mySubmissions()]).then(function (res) {
        var cloud = res[0] || [];
        var mine = res[1] || [];
        /* 服务器数据到手（哪怕是空），统计数字这时才允许落地 */
        cloudSettled = true;
        if (!cloud.length && !mine.length) {
          renderAll(payload);
          return;
        }
        payload.mine = mine;

        /* The server copy is authoritative: a student's own draft is kept in
           this browser under the same id but without uploaded file URLs. */
        var byId = {};
        cloud.forEach(function (a) {
          byId[a.id] = a;
        });
        var mineById = {};
        mine.forEach(function (m) {
          mineById[m.id] = m;
        });
        var changed = false;
        payload.answers = payload.answers.map(function (a) {
          var merged = byId[a.id] ? byId[a.id] : a;
          if (mineById[a.id]) {
            merged = Object.assign({}, merged, {
              mine: true,
              grade: mineById[a.id].grade,
              gradedAt: mineById[a.id].gradedAt,
              feedback: merged.feedback || mineById[a.id].feedback,
              revision: mineById[a.id].revision,
              status: mineById[a.id].status,
            });
          }
          if (merged !== a) {
            changed = true;
            return merged;
          }
          return a;
        });
        var known = {};
        payload.answers.forEach(function (a) {
          known[a.id] = true;
        });
        /* own withdrawn answers must not be injected back into the public list */
        cloud
          .filter(function (a) {
            /* Replies only ever come back as published, so a withdrawn answer
               is already absent here — no need to exclude my own rows. */
            return !known[a.id];
          })
          .forEach(function (a) {
            payload.answers.push(a);
            changed = true;
          });
        if (!changed) {
          renderAll(payload);
          return;
        }
        cloud.concat(mine).forEach(function (a) {
          if (a.date && (!payload.updated || a.date > payload.updated)) {
            payload.updated = a.date;
          }
        });
        renderAll(payload);
      }).then(function () {
        /* Fetch only visible cards; late translations never replace the original
           card, its PDF preview, or the reader's current interaction state. */
        var answers = payload.answers.filter(function (a) {
          return document.getElementById(a.id) && !(a.attachments || []).some(isPdfFile);
        });
        return backend.fetchTranslations(answers).then(function (translations) {
          translations.forEach(function (t) {
            var a = answers.find(function (answer) { return answer.id === t.submission_id; });
            var card = document.getElementById(a.id);
            if (!card || card.querySelector("[data-answer-translated]")) return;
            a.translation = t;
            var template = document.createElement("template");
            template.innerHTML = answerCard(a);
            var original = card.querySelector("[data-answer-original]");
            if (!original) return;
            original.before(template.content.querySelector(".answer-translation__toolbar"));
            original.after(template.content.querySelector("[data-answer-translated]"));
          });
          typeset();
        }).catch(function (err) {
          console.warn("[translations] 译文加载失败，已自动重试：", err.message);
        });
      });
    });
  }

  /* 服务器上的答案要等一会儿才取回来。这期间把写死的「0」换成占位符，
     免得同学以为统计坏了。只有真的接了服务器才这么做 ——
     用本地 answers.json 的时候，构建时的数字本来就是对的。 */
  var cloudSettled = false;

  function markStatsPending() {
    if (!(window.OEMBackend && window.OEMBackend.supabaseReady)) return;
    each("[data-stat-recent]", function (el) {
      el.textContent = "正在统计同学答案…";
    });
    each("[data-chapter-solved]", function (el) {
      el.textContent = "…";
    });
    each("[data-chapter-summary]", function (el) {
      el.textContent = "正在统计…";
    });
    each("[data-exercise-badge]", function (el) {
      el.textContent = "…";
      el.className = "tag";
    });
  }

  document.addEventListener("click", function (event) {
    var button = event.target.closest("[data-toggle-answer-translation]");
    if (!button) return;
    var card = button.closest(".answer-card");
    var original = card.querySelector("[data-answer-original]");
    var translated = card.querySelector("[data-answer-translated]");
    if (!original || !translated) return;
    var show = translated.hidden;
    translated.hidden = !show;
    original.hidden = show;
    button.setAttribute("aria-pressed", String(show));
    button.textContent = show ? "查看原文" : "查看译文";
    typeset();
  });

  function renderAll(payload) {
    renderExercise(payload);
    renderRecent(payload);
    renderWall(payload);
    updateStats(payload.answers);
    typeset();
    document.dispatchEvent(new CustomEvent("answers:loaded", { detail: payload }));
  }

  /* 首页、章节页上的统计数字是构建时按静态 answers.json 写好的，
     而同学真正提交的答案在服务器上。这里用实时数据把它们改过来，
     否则会出现「习题页有答案、首页却还是 0」的矛盾。 */
  function updateStats(answers) {
    /* 服务器数据还没回来之前不要写统计数字：第一次渲染用的是构建时的静态
       数据（永远是 0），写下去会把「正在统计…」的占位符冲掉。 */
    if (!cloudSettled && window.OEMBackend && window.OEMBackend.supabaseReady) return;

    var list = visible(answers || []);

    /* 读不到服务器数据时，不能显示「0」——那会和习题页上真实存在的答案打架。
       这种情况显示「—」，明确表示「不知道」。 */
    if (
      window.OEMBackend &&
      window.OEMBackend.supabaseReady &&
      window.OEMBackend.lastFetchOk &&
      window.OEMBackend.lastFetchOk() === false
    ) {
      each("[data-stat-recent]", function (el) {
        el.textContent = "同学答案统计暂时取不到";
      });
      each("[data-chapter-solved]", function (el) {
        el.textContent = "—";
      });
      each("[data-chapter-summary]", function (el) {
        el.textContent = "统计暂时取不到";
      });
      each("[data-exercise-badge]", function (el) {
        el.textContent = "—";
        el.className = "tag";
      });
      var wall = document.querySelector("[data-wall-summary]");
      if (wall) wall.textContent = "暂时读不到服务器上的答案，请稍后刷新重试。";
      return;
    }

    var perExercise = {};
    list.forEach(function (a) {
      var k = String(a.exercise);
      perExercise[k] = (perExercise[k] || 0) + 1;
    });
    var perChapter = {};
    Object.keys(perExercise).forEach(function (k) {
      var ch = k.split(".")[0];
      perChapter[ch] = (perChapter[ch] || 0) + 1; // 有解答的题数
    });
    var answersPerChapter = {};
    list.forEach(function (a) {
      var ch = String(a.exercise).split(".")[0];
      answersPerChapter[ch] = (answersPerChapter[ch] || 0) + 1;
    });

    /* 首页那条「N 条同学答案」：口径由 site.stats 决定。
       配了 start / end 就按区间数（例如「建站到 2027-01-15」），
       没配就退回「本月」。 */
    var recent = document.querySelector("[data-stat-recent]");
    if (recent) {
      var stats = CONFIG.stats || {};
      var label = stats.label || "本月";
      var thisMonth = new Date().toISOString().slice(0, 7);
      var n = list.filter(function (a) {
        var day = String(a.date || "").slice(0, 10);
        if (!day) return false;
        if (stats.start && day < stats.start) return false;
        if (stats.end && day > stats.end) return false;
        if (!stats.start && !stats.end) return day.indexOf(thisMonth) === 0;
        return true;
      }).length;
      recent.textContent = label + "新增 " + n + " 条同学答案";
    }

    /* 「全部答案」页的抬头 */
    var wallSummary = document.querySelector("[data-wall-summary]");
    if (wallSummary) {
      if (list.length) {
        var latest = list
          .map(function (a) {
            return a.date || "";
          })
          .sort()
          .pop();
        wallSummary.textContent =
          "共 " + list.length + " 条已收录的解答，按提交时间从新到旧排列。" +
          (latest ? "数据最后更新：" + latest + "。" : "");
      } else {
        wallSummary.textContent =
          "还没有同学在这里提交答案。同学从「上传答案」提交之后，就会出现在这里，并且可以按习题或关键词筛选。";
      }
    }

    /* 首页章节列表：「N 题 · X 题有解答」 */
    each("[data-chapter-solved]", function (el) {
      var num = String(Number(el.getAttribute("data-chapter-solved").replace(/\D/g, "")));
      el.textContent = perChapter[num] || 0;
    });

    /* 章节页顶部：「X 题有解答 · 共 Y 条答案」 */
    each("[data-chapter-summary]", function (el) {
      var num = String(Number(el.getAttribute("data-chapter-summary").replace(/\D/g, "")));
      el.textContent =
        (perChapter[num] || 0) + " 题有解答 · 共 " + (answersPerChapter[num] || 0) + " 条答案";
    });

    /* 章节页习题列表：把「待提交」换成「N 个答案」 */
    each("[data-exercise-badge]", function (el) {
      var n = perExercise[el.getAttribute("data-exercise-badge")] || 0;
      el.textContent = n ? n + " 个答案" : "待提交";
      el.className = n ? "tag tag--count" : "tag";
    });

    /* 站内搜索结果的副标题里也写着「暂无同学答案」，同样是构建时写死的 */
    if (Array.isArray(window.SEARCH_INDEX)) {
      window.SEARCH_INDEX.forEach(function (item) {
        if (!item.c) return;
        if (item.x) {
          var n = perExercise[item.x] || 0;
          item.c = item.c.replace(
            /(暂无同学答案|\d+ 个同学答案)/,
            n ? n + " 个同学答案" : "暂无同学答案",
          );
        } else if (item.xc) {
          var num = String(Number(item.xc.replace(/\D/g, "")));
          item.c = item.c.replace(/\d+ 题有解答/, (perChapter[num] || 0) + " 题有解答");
        }
      });
    }
  }

  function each(selector, fn) {
    var nodes = document.querySelectorAll(selector);
    for (var i = 0; i < nodes.length; i++) fn(nodes[i]);
  }

  /* Expose the small toolkit for the submit page. */
  window.OEM = {
    url: url,
    md: md,
    esc: esc,
    escAttr: escAttr,
    typeset: typeset,
    readLocal: readLocal,
    writeLocal: writeLocal,
    inlineData: inlineData,
    answerCard: answerCard,
    attachmentList: attachmentList,
    bodyHtml: bodyHtml,
    isImageFile: isImageFile,
    ICONS: ICONS,
  };

  /* 附件图片万一没加载出来（桶权限不对、文件被删），给一句提示，
     而不是留一个破图标的空位。error 事件不冒泡，所以用捕获阶段监听。 */
  document.addEventListener(
    "error",
    function (e) {
      var el = e.target;
      if (!el || el.tagName !== "IMG" || !el.closest) return;
      var figure = el.closest(".answer-figure");
      if (figure) {
        figure.classList.add("answer-figure--broken");
        var hint = figure.querySelector(".answer-figure__hint");
        if (hint) hint.textContent = "图片没能加载，点文件名打开原文件";
        explainImageError(el.getAttribute("src"), function (text) {
          if (figure.classList.contains("answer-figure--broken") && hint) {
            hint.textContent = text;
          }
        });
        return;
      }
      if (el.closest(".answer-card__body, .preview-pane")) {
        el.classList.add("img--broken");
      }
    },
    true,
  );

  /* Problem statements and reference solutions ship as escaped markdown in the
     page. They must be converted *now*, while this script runs during parsing,
     because MathJax is loaded with `defer` and would otherwise consume the raw
     `$...$` delimiters first. */
  renderMarkdownBlocks();

  document.addEventListener("click", function (event) {
    var button = event.target.closest("[data-problem-language]");
    if (!button) return;
    var section = button.closest("section");
    var language = button.getAttribute("data-problem-language");
    section.querySelectorAll("[data-problem-panel]").forEach(function (panel) {
      panel.hidden = panel.getAttribute("data-problem-panel") !== language;
    });
    section.querySelectorAll("[data-problem-language]").forEach(function (control) {
      control.setAttribute("aria-pressed", String(control === button));
    });
    typeset();
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
