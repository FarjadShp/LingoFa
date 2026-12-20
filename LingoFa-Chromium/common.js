"use strict";
/* تنظیمات مشترک بین پس‌زمینه، پاپ‌آپ، صفحهٔ تنظیمات و اسکریپت صفحه */
(function (g) {
  const DEFAULTS = {
    enabled: true,
    engine: "google",            // google | gemini | custom
    style: "fluent",             // fluent | literal
    hoverOriginal: false,
    useVazirmatn: true,
    aiDirect: false,
    apiKeys: { gemini: "", custom: "" },
    models: { gemini: "gemini-3.6-flash", custom: "" },
    baseUrl: "",                 // فقط برای موتور سفارشی (سازگار با OpenAI)
    limits: { gemini: 0, custom: 0 },   // سقف روزانهٔ درخواست؛ ۰ = نامحدود
    useCustomPrompt: false,
    customPrompt: "",
    batchSize: 25,
    debounceMs: 300
  };

  function merge(base, extra) {
    const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
    if (!extra || typeof extra !== "object") return out;
    for (const k of Object.keys(extra)) {
      if (base[k] && typeof base[k] === "object" && !Array.isArray(base[k])) out[k] = merge(base[k], extra[k]);
      else if (extra[k] !== undefined && extra[k] !== null) out[k] = extra[k];
    }
    return out;
  }

  async function getSettings() {
    const got = await browser.storage.local.get("settings");
    return merge(DEFAULTS, got.settings);
  }
  async function saveSettings(s) { await browser.storage.local.set({ settings: s }); }

  g.DuoFa = { DEFAULTS, merge, getSettings, saveSettings };
})(typeof self !== "undefined" ? self : globalThis);
