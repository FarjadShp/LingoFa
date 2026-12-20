"use strict";
/* لایهٔ سازگاری Edge/Chromium: همان API نسخهٔ فایرفاکس (browser.*) را فراهم می‌کند
   تا کد اصلی افزونه بدون هیچ تغییری کار کند. در فایرفاکس هیچ کاری نمی‌کند. */
(function (g) {
  if (typeof g.browser !== "undefined" && g.browser && g.browser.runtime) return;
  const c = g.chrome;
  if (!c || !c.runtime) return;

  // در Chromium شنوندهٔ onMessage نمی‌تواند Promise برگرداند؛ باید sendResponse صدا زده شود
  const wrapped = new Map();
  const onMessage = {
    addListener(fn) {
      const w = (msg, sender, sendResponse) => {
        let r;
        try { r = fn(msg, sender); } catch (e) { return false; }
        if (r && typeof r.then === "function") {
          r.then(
            (v) => sendResponse(v),
            (e) => sendResponse({ ok: false, error: String((e && e.message) || e) })
          );
          return true; // پاسخ ناهمگام
        }
        return false;
      };
      wrapped.set(fn, w);
      c.runtime.onMessage.addListener(w);
    },
    removeListener(fn) {
      const w = wrapped.get(fn);
      if (w) { c.runtime.onMessage.removeListener(w); wrapped.delete(fn); }
    },
    hasListener(fn) { return wrapped.has(fn); }
  };

  const local = c.storage.local;
  g.browser = {
    runtime: {
      onMessage,
      sendMessage: (m) => c.runtime.sendMessage(m),
      getURL: (p) => c.runtime.getURL(p),
      getManifest: () => c.runtime.getManifest(),
      openOptionsPage: () => c.runtime.openOptionsPage()
    },
    storage: {
      local: {
        get: (k) => local.get(k),
        set: (o) => local.set(o),
        remove: (k) => local.remove(k)
      },
      onChanged: c.storage.onChanged
    },
    tabs: c.tabs ? {
      query: (q) => c.tabs.query(q),
      sendMessage: (id, m, o) => (o ? c.tabs.sendMessage(id, m, o) : c.tabs.sendMessage(id, m))
    } : undefined,
    permissions: c.permissions ? {
      request: (p) => c.permissions.request(p),   // مستقیم و همگام تا «اقدام کاربر» حفظ شود
      contains: (p) => c.permissions.contains(p)
    } : undefined
  };
})(typeof self !== "undefined" ? self : globalThis);
