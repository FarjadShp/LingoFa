(() => {
  "use strict";
  if (window.__duoFa2) return;
  window.__duoFa2 = true;

  let S = DuoFa.merge(DuoFa.DEFAULTS, {});

  // حروف عربی (بدون ارقام) و حروف مخصوص فارسی (برای تشخیص متنی که از قبل فارسی است)
  const AR = /[\u0621-\u063A\u0641-\u064A\u0671-\u06D3]/;
  const FA_ONLY = /[\u067E\u0686\u0698\u06AF\u06A9\u06CC]/;
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "CODE", "PRE"]);

  const tracked = new WeakMap();   // گره متن ← { orig, fa }
  const pending = new Map();       // متن اصلی ← مجموعهٔ گره‌ها

  /* ---------------- ابزارها ---------------- */
  function core(value) {
    const m = /^([\s\u200e\u200f\u202a-\u202e\u2066-\u2069]*)([\s\S]*?)([\s\u200e\u200f\u202a-\u202e\u2066-\u2069]*)$/.exec(value);
    return { lead: m[1], text: m[2], trail: m[3] };
  }
  function eligible(node) {
    const p = node.parentElement;
    if (!p) return false;
    if (SKIP_TAGS.has(p.nodeName.toUpperCase())) return false;
    if (p.isContentEditable) return false;
    if (p.closest("[data-dlfa-skip]")) return false;
    return true;
  }
  function parentOf(node) {
    return node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
  }

  /* ---- گروه‌های حرف‌به‌حرف ----
     دولینگو بعضی جمله‌ها (مثل حباب شخصیت) را حرف‌به‌حرف در spanهای جدا با aria-hidden می‌گذارد.
     کل این spanها را یک جمله حساب می‌کنیم، یک‌جا ترجمه می‌کنیم و ترجمه را در span اول می‌گذاریم. */
  const groupState = new WeakMap();   // عنصر والد ← { orig, fa }
  const groups = new Set();           // والدهایی که ترجمه کرده‌ایم
  function letterSpans(c) {
    return [...c.children].filter((x) => x.nodeName === "SPAN" && x.getAttribute("aria-hidden") === "true" && x.children.length === 0);
  }
  function groupContainerOf(node) {
    const p = node.parentElement;
    if (!p || p.nodeName !== "SPAN" || p.getAttribute("aria-hidden") !== "true") return null;
    const c = p.parentElement;
    return c && letterSpans(c).length >= 2 ? c : null;
  }
  function trEl(c) { return c.querySelector(":scope > [data-dlfa-tr]"); }
  function groupCandidate(c) {
    const spans = letterSpans(c);
    if (spans.length < 2) return null;
    const joined = spans.map((x) => x.textContent).join("");
    if (joined.length > 1200 || !AR.test(joined) || FA_ONLY.test(joined)) return null;
    const text = joined.trim();
    if (text.length < 2) return null;
    const st = groupState.get(c);
    if (st && st.orig === text && trEl(c)) return null;   // همین جمله قبلاً ترجمه شده
    return text;
  }
  // برگرداندن حالت اصلی یک گروه (حذف ترجمه و نمایش دوبارهٔ حرف‌ها)
  function clearGroup(c) {
    const t = trEl(c);
    if (t) t.remove();
    for (const x of letterSpans(c)) x.style.removeProperty("display");
    if (c.hasAttribute("data-dlfa-title")) { c.removeAttribute("title"); c.removeAttribute("data-dlfa-title"); }
    groupState.delete(c);
    groups.delete(c);
  }

  // دلیل پذیرفته‌نشدن یک گره متن؛ "ok" یعنی کاندید ترجمه است (برای تشخیص هم استفاده می‌شود)
  function why(node) {
    const v = node.nodeValue;
    if (!v) return "empty";
    if (!v.trim()) return groupContainerOf(node) ? "inGroup" : "empty";
    if (v.length > 1200) return "tooLong";
    if (groupContainerOf(node)) return "inGroup";
    const tr = tracked.get(node);
    if (tr && tr.fa === v) return "alreadyTranslated";
    if (!AR.test(v)) return "noArabicLetters";
    if (FA_ONLY.test(v)) return "looksPersian";
    const p = parentOf(node);
    if (!p) return "noParent";
    if (SKIP_TAGS.has(p.nodeName.toUpperCase())) return "skipTag:" + p.nodeName;
    if (p.isContentEditable) return "editable";
    if (p.closest("[data-dlfa-skip]")) return "skipAttr";
    if (p.closest("[data-dlfa-tr]")) return "ownOutput";
    if (core(v).text.length < 2) return "tooShort";
    return "ok";
  }
  function candidate(node) {
    return why(node) === "ok" ? core(node.nodeValue).text : null;
  }
  const shadowRoots = new Set();   // ریشه‌های Shadow DOM که پیدا کرده‌ایم
  function allRoots() {
    const out = [];
    if (document.body) out.push(document.body);
    for (const r of shadowRoots) if (r.host && r.host.isConnected) out.push(r);
    return out;
  }
  function walkAll(fn) {
    for (const root of allRoots()) {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = w.nextNode())) fn(n);
    }
  }

  /* ---------------- صف و ارسال دسته‌ای ---------------- */
  function queue(node) {
    const g = groupContainerOf(node);
    if (g) {
      const gt = groupCandidate(g);
      if (gt) {
        const st = groupState.get(g);
        if (st && st.orig !== gt) clearGroup(g);
        addPending(gt, g);
      }
      return;
    }
    const t = candidate(node);
    if (!t) return;
    addPending(t, node);
  }
  function addPending(text, node) {
    let set = pending.get(text);
    if (!set) { set = new Set(); pending.set(text, set); }
    set.add(node);
    schedule();
  }

  let timer;
  function schedule() { clearTimeout(timer); timer = setTimeout(flush, Math.max(50, S.debounceMs | 0)); }

  const jobs = [];
  let running = 0;
  function enqueueJob(fn) { jobs.push(fn); pump(); }
  function pump() {
    while (running < 2 && jobs.length) {
      running++;
      jobs.shift()().finally(() => { running--; pump(); });
    }
  }

  function flush() {
    if (!S.enabled || !pending.size) { pending.clear(); return; }
    const entries = [...pending.entries()];
    pending.clear();
    const size = Math.max(1, S.batchSize | 0);
    for (let i = 0; i < entries.length; i += size) {
      const chunk = entries.slice(i, i + size);
      enqueueJob(() => sendChunk(chunk));
    }
  }

  async function sendChunk(chunk) {
    let res;
    try { res = await browser.runtime.sendMessage({ type: "translateBatch", texts: chunk.map((e) => e[0]) }); }
    catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
    if (!res) return;
    if (res.results) {
      chunk.forEach(([text, nodes], i) => {
        const fa = res.results[i];
        if (fa) for (const n of nodes) { if (n.attrEl) applyAttr(n.attrEl, n.attr, text, fa); else if (n.nodeType === 1) applyGroup(n, text, fa); else apply(n, text, fa); }
      });
    }
    if (res.error) toast(res.error, !!res.needKey);
  }

  function apply(node, orig, fa) {
    if (!S.enabled || !node.isConnected) return;
    const v = node.nodeValue;
    const tr = tracked.get(node);
    const c = core(v);
    if (c.text !== orig && !(tr && tr.fa === v)) return;   // متن در این فاصله عوض شده
    const nv = c.lead + fa + c.trail;
    tracked.set(node, { orig, fa: nv });
    node.nodeValue = nv;
    decorate(parentOf(node), orig);
  }

  function applyGroup(c, orig, fa) {
    if (!S.enabled || !c.isConnected) return;
    const spans = letterSpans(c);
    if (spans.length < 2) return;
    if (spans.map((x) => x.textContent).join("").trim() !== orig) return;   // جمله در این فاصله عوض شده
    let t = trEl(c);
    if (!t) {
      t = document.createElement("span");
      t.setAttribute("data-dlfa-tr", "1");
      t.setAttribute("data-dlfa", "1");
      c.insertBefore(t, c.firstChild);
    }
    t.textContent = fa;
    // حرف‌های اصلی را دست‌نخورده نگه می‌داریم (فقط پنهان می‌کنیم) تا با بازنویسی React به‌هم نریزند
    for (const x of spans) x.style.setProperty("display", "none", "important");
    groupState.set(c, { orig, fa });
    groups.add(c);
    decorate(c, orig);
  }

  function decorate(p, orig) {
    if (!p) return;
    p.setAttribute("data-dlfa", "1");
    if (S.hoverOriginal && !p.hasAttribute("title")) {
      p.setAttribute("title", orig);
      p.setAttribute("data-dlfa-title", "1");
    }
  }

  /* ---- ویژگی‌های متنی (placeholder) ---- */
  const ATTRS = ["placeholder"];
  const ATTR_SEL = ATTRS.map((a) => "[" + a + "]").join(",");
  const attrState = new WeakMap();     // عنصر ← { [attr]: { orig, fa, full } }
  const attrTargets = new WeakMap();   // عنصر ← { [attr]: هدف صف }
  const attrEls = new Set();
  function attrTarget(el, attr) {
    let m = attrTargets.get(el);
    if (!m) { m = {}; attrTargets.set(el, m); }
    return m[attr] || (m[attr] = { attrEl: el, attr });
  }
  function attrCandidate(el, attr) {
    const v = el.getAttribute(attr);
    if (!v || v.length > 300) return null;
    const st = attrState.get(el);
    if (st && st[attr] && st[attr].fa === v) return null;
    if (!AR.test(v) || FA_ONLY.test(v)) return null;
    if (el.closest("[data-dlfa-skip]")) return null;
    const t = core(v).text;
    return t.length < 2 ? null : t;
  }
  function queueAttr(el, attr) {
    const t = attrCandidate(el, attr);
    if (t) addPending(t, attrTarget(el, attr));
  }
  function queueAttrsIn(root) {
    if (root.nodeType === 1) for (const a of ATTRS) if (root.hasAttribute(a)) queueAttr(root, a);
    for (const el of root.querySelectorAll(ATTR_SEL)) for (const a of ATTRS) if (el.hasAttribute(a)) queueAttr(el, a);
  }
  function applyAttr(el, attr, orig, fa) {
    if (!S.enabled || !el.isConnected) return;
    const v = el.getAttribute(attr);
    if (!v) return;
    const states = attrState.get(el) || {};
    const st = states[attr];
    const c = core(v);
    if (c.text !== orig && !(st && st.fa === v)) return;
    const nv = c.lead + fa + c.trail;
    states[attr] = { orig, fa: nv, full: st ? st.full : v };
    attrState.set(el, states);
    attrEls.add(el);
    el.setAttribute(attr, nv);
  }

  /* ---------------- اسکن و مشاهدهٔ تغییرات ---------------- */
  function scan(root) {
    if (!S.enabled || !root) return;
    if (root.nodeType === 3) { queue(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 11) return;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) queue(n);
    queueAttrsIn(root);
  }

  const mo = new MutationObserver((muts) => {
    if (!S.enabled) return;
    for (const m of muts) {
      if (m.type === "characterData") queue(m.target);
      else if (m.type === "attributes") queueAttr(m.target, m.attributeName);
      else for (const n of m.addedNodes) scan(n);
    }
  });
  function observeRoot(root) {
    mo.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  // یافتن Shadow DOMهای تازه (در فایرفاکس حتی نوع closed هم از طریق openOrClosedShadowRoot در دسترس است)
  const shadowStyles = [];
  function addShadowFont(sr) {
    const st = document.createElement("style");
    st.textContent = '[data-dlfa]{font-family:"DuoFaVazir",Tahoma,sans-serif !important}';
    st.disabled = !(S.useVazirmatn && S.enabled);
    sr.appendChild(st);
    shadowStyles.push(st);
  }

  function discoverShadows() {
    if (!document.body) return;
    for (const el of document.body.querySelectorAll("*")) {
      if (el === host) continue;
      const sr = el.openOrClosedShadowRoot || el.shadowRoot;
      if (sr && !shadowRoots.has(sr)) {
        shadowRoots.add(sr);
        addShadowFont(sr);
        observeRoot(sr);
        scan(sr);
      }
    }
  }

  // جاروی دوره‌ای: هر متن عربی که مشاهده‌گر تغییرات از دستش داده باشد را می‌گیرد
  function periodic() {
    if (!S.enabled || !document.body) return;
    scan(document.body);
    for (const r of shadowRoots) if (r.host && r.host.isConnected) scan(r);
  }

  function rescanAll() {
    for (const el of [...attrEls]) {
      const states = attrState.get(el);
      if (!states || !el.isConnected) { attrEls.delete(el); continue; }
      for (const a of Object.keys(states)) addPending(states[a].orig, attrTarget(el, a));
    }
    for (const c of groups) {
      const st = groupState.get(c);
      if (st && c.isConnected) addPending(st.orig, c); else groups.delete(c);
    }
    walkAll((n) => {
      const t = tracked.get(n);
      if (t && t.fa === n.nodeValue) addPending(t.orig, n);
      else queue(n);
    });
  }

  function restoreAll() {
    pending.clear();
    for (const el of attrEls) {
      const states = attrState.get(el) || {};
      for (const a of Object.keys(states)) if (el.getAttribute(a) === states[a].fa) el.setAttribute(a, states[a].full);
      attrState.delete(el);
    }
    attrEls.clear();
    for (const c of [...groups]) clearGroup(c);
    groups.clear();
    walkAll((n) => {
      const t = tracked.get(n);
      if (t && t.fa === n.nodeValue) {
        const c = core(n.nodeValue);
        n.nodeValue = c.lead + t.orig + c.trail;
        tracked.delete(n);
      }
    });
    document.querySelectorAll("[data-dlfa-title]").forEach((el) => {
      el.removeAttribute("title"); el.removeAttribute("data-dlfa-title");
    });
    document.querySelectorAll("[data-dlfa]").forEach((el) => el.removeAttribute("data-dlfa"));
  }

  function applyDecor() {
    document.documentElement.toggleAttribute("data-dlfa-font", !!S.useVazirmatn && !!S.enabled);
    for (const st of shadowStyles) st.disabled = !(S.useVazirmatn && S.enabled);
    if (S.hoverOriginal && S.enabled) {
      for (const c of groups) { const st = groupState.get(c); if (st) decorate(c, st.orig); }
      walkAll((n) => { const t = tracked.get(n); if (t && t.fa === n.nodeValue) decorate(parentOf(n), t.orig); });
    } else {
      document.querySelectorAll("[data-dlfa-title]").forEach((el) => {
        el.removeAttribute("title"); el.removeAttribute("data-dlfa-title");
      });
    }
  }

  /* ---------------- فونت وزیرمتن ---------------- */
  function injectFontCss() {
    const st = document.createElement("style");
    const reg = browser.runtime.getURL("fonts/Vazirmatn-Regular.woff2");
    const bold = browser.runtime.getURL("fonts/Vazirmatn-Bold.woff2");
    st.textContent =
      '@font-face{font-family:"DuoFaVazir";font-weight:400;src:url("' + reg + '") format("woff2")}' +
      '@font-face{font-family:"DuoFaVazir";font-weight:700;src:url("' + bold + '") format("woff2")}' +
      'html[data-dlfa-font] [data-dlfa]{font-family:"DuoFaVazir",Tahoma,sans-serif !important}';
    (document.head || document.documentElement).appendChild(st);
  }

  /* ---------------- رابط کاربری: پیام و ویرایشگر اصلاح ---------------- */
  const host = document.createElement("div");
  host.style.cssText = "all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>
      *{box-sizing:border-box;font-family:"DuoFaVazir",Tahoma,"Segoe UI",sans-serif}
      [hidden]{display:none!important}
      .toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);max-width:min(92vw,460px);direction:rtl;text-align:right;background:#2b3640;color:#fff;border-radius:12px;padding:10px 14px;font-size:14px;line-height:1.8;box-shadow:0 6px 24px rgba(0,0,0,.35)}
      .toast .lk{color:#7fd1ff;cursor:pointer;text-decoration:underline;margin-inline-start:8px}
      .dlg{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center}
      .box{direction:rtl;text-align:right;width:min(92vw,420px);background:#fff;color:#1f2933;border-radius:14px;padding:16px;box-shadow:0 10px 36px rgba(0,0,0,.4)}
      .lbl{font-size:12px;color:#6b7785;margin:6px 0 2px}
      .orig{background:#f1f4f6;border-radius:8px;padding:8px 10px;font-size:15px;line-height:1.8}
      textarea{width:100%;min-height:80px;border:1px solid #c5ced6;border-radius:8px;padding:8px 10px;font-size:15px;line-height:1.8;direction:rtl;background:#fff;color:inherit}
      .btns{display:flex;gap:8px;margin-top:12px}
      button{border:0;border-radius:8px;padding:8px 16px;font-size:14px;cursor:pointer;color:#fff;background:#58cc02}
      button.c{background:#8895a1}
      button.d{background:#d33}
    </style>
    <div class="toast" hidden><span class="tm"></span><span class="lk" hidden>باز کردن تنظیمات</span></div>
    <div class="dlg" hidden>
      <div class="box">
        <div class="lbl">متن اصلی</div><div class="orig"></div>
        <div class="lbl">ترجمهٔ درست (برای همیشه ذخیره می‌شود)</div>
        <textarea></textarea>
        <div class="btns"><button class="s">ذخیره</button><button class="c">لغو</button></div>
      </div>
    </div>`;
  document.documentElement.appendChild(host);
  const $ = (s) => root.querySelector(s);
  const toastEl = $(".toast"), toastMsg = $(".tm"), toastLink = $(".lk");
  const dlg = $(".dlg"), origEl = $(".orig"), ta = $("textarea"), btnS = $(".s"), btnC = $(".c");

  let toastTimer, lastToast = "";
  function toast(msg, offerSettings) {
    if (msg === lastToast && !toastEl.hidden) return;
    lastToast = msg;
    toastMsg.textContent = msg;
    toastLink.hidden = !offerSettings;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; lastToast = ""; }, 9000);
  }
  toastLink.addEventListener("click", () => browser.runtime.sendMessage({ type: "openOptions" }));

  let editing = null;
  function openEditor(orig, current) {
    editing = { orig };
    origEl.textContent = orig;
    ta.value = current;
    dlg.hidden = false;
    ta.focus();
  }
  async function saveEdit() {
    if (!editing) return;
    const { orig } = editing;
    editing = null;
    dlg.hidden = true;
    await browser.runtime.sendMessage({ type: "setCorrection", orig, fa: ta.value });
    rescanAll();
  }
  btnS.addEventListener("click", saveEdit);
  btnC.addEventListener("click", () => { editing = null; dlg.hidden = true; });
  dlg.addEventListener("mousedown", (e) => { if (e.target === dlg) { editing = null; dlg.hidden = true; } });
  ta.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); saveEdit(); }
    if (e.key === "Escape") { editing = null; dlg.hidden = true; }
  });
  ta.addEventListener("keyup", (e) => e.stopPropagation());
  ta.addEventListener("keypress", (e) => e.stopPropagation());

  function groupFromEvent(e) {
    let x = e.composedPath()[0];
    if (x && x.nodeType === 3) x = x.parentElement;
    for (let i = 0; x && i < 5; i++, x = x.parentElement) {
      if (groups.has(x) && groupState.get(x)) return x;
    }
    return null;
  }

  function nodeAtPoint(e) {
    let n = null;
    if (document.caretPositionFromPoint) {
      const cp = document.caretPositionFromPoint(e.clientX, e.clientY);
      if (cp && cp.offsetNode && cp.offsetNode.nodeType === 3) n = cp.offsetNode;
    } else if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (r && r.startContainer && r.startContainer.nodeType === 3) n = r.startContainer;
    }
    const ok = (x) => { const t = x && tracked.get(x); return !!(t && t.fa === x.nodeValue); };
    if (ok(n)) return n;
    if (e.target && e.target.nodeType === 1) {
      const w = document.createTreeWalker(e.target, NodeFilter.SHOW_TEXT);
      let x;
      while ((x = w.nextNode())) if (ok(x)) return x;
    }
    return null;
  }

  // Alt+Shift+کلیک: گزارش تشخیصی از ساختار همان نقطه را در کلیپ‌بورد کپی می‌کند
  function diagnose(el) {
    let base = el;
    for (let i = 0; i < 2 && base.parentElement; i++) base = base.parentElement;
    const nodes = [];
    const w = document.createTreeWalker(base, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode()) && nodes.length < 25) {
      const v = n.nodeValue;
      if (!v || !v.trim()) continue;
      nodes.push({ text: v.slice(0, 50), why: why(n), codes: [...v.slice(0, 4)].map((c) => c.codePointAt(0).toString(16)).join(" ") });
    }
    return JSON.stringify({
      url: location.href.replace(/\?.*/, ""),
      inFrame: window !== window.top,
      shadowRoots: shadowRoots.size,
      path: (() => { const a = []; let x = el; while (x && a.length < 6) { a.push(x.nodeName.toLowerCase() + (x.getAttribute && x.getAttribute("data-test") ? "[" + x.getAttribute("data-test") + "]" : "")); x = x.parentElement; } return a.join(" < "); })(),
      nodes,
      attrs: [...base.querySelectorAll(ATTR_SEL)].slice(0, 10).map((x) => ATTRS.map((a) => a + '=' + (x.getAttribute(a) || '')).join(' ')),
      html: base.outerHTML.slice(0, 2500)
    }, null, 1);
  }

  document.addEventListener("click", (e) => {
    if (!e.altKey || e.composedPath().includes(host)) return;
    if (e.shiftKey) {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      const target = e.composedPath()[0];
      const el = target && target.nodeType === 1 ? target : (target && target.parentElement);
      if (!el) return;
      const report = diagnose(el);
      navigator.clipboard.writeText(report).then(
        () => toast("گزارش تشخیصی کپی شد. آن را در چت بچسبانید.", false),
        () => toast("کپی در کلیپ‌بورد ممکن نشد.", false));
      return;
    }
    if (!S.enabled) return;
    const gc = groupFromEvent(e);
    if (gc) {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      const st = groupState.get(gc);
      openEditor(st.orig, st.fa);
      return;
    }
    const node = nodeAtPoint(e);
    if (!node) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    const tr = tracked.get(node);
    openEditor(tr.orig, core(tr.fa).text);
  }, true);

  /* ---------------- دکمهٔ «تلاش دوباره» (از پاپ‌آپ) ---------------- */
  function forceRetry() {
    if (!S.enabled) return { ok: false, off: true };
    discoverShadows();
    lastToast = "";
    scan(document.body);
    for (const r of shadowRoots) if (r.host && r.host.isConnected) scan(r);
    const n = pending.size;
    clearTimeout(timer);
    flush();
    return { ok: true, queued: n };
  }
  browser.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "retry") return Promise.resolve(forceRetry());
  });

  /* ---------------- راه‌اندازی ---------------- */
  browser.storage.onChanged.addListener((ch, area) => {
    if (area !== "local" || !ch.settings) return;
    const old = S;
    S = DuoFa.merge(DuoFa.DEFAULTS, ch.settings.newValue);
    if (old.enabled !== S.enabled) {
      if (S.enabled) { applyDecor(); rescanAll(); } else { restoreAll(); applyDecor(); }
      return;
    }
    applyDecor();
    if (S.enabled && (old.engine !== S.engine || old.style !== S.style || old.aiDirect !== S.aiDirect)) rescanAll();
  });

  (async () => {
    S = await DuoFa.getSettings();
    injectFontCss();
    applyDecor();
    if (document.body) {
      observeRoot(document.body);
      scan(document.body);
      discoverShadows();
      setInterval(periodic, 2000);
      setInterval(discoverShadows, 4000);
    }
  })();
})();
