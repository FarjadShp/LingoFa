"use strict";

/* ================= ابزارهای عمومی ================= */
class EngineError extends Error {
  constructor(msg, extra) { super(msg); Object.assign(this, extra || {}); }
}

function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/* ================= کش، اصلاحات کاربر، مصرف روزانه ================= */
const CACHE_MAX = 15000;
let cacheMap = null, cacheTimer = null;

async function loadCache() {
  if (cacheMap) return cacheMap;
  const got = await browser.storage.local.get("cache");
  cacheMap = new Map(Object.entries(got.cache || {}));
  return cacheMap;
}
async function writeCache() {
  const o = {};
  for (const [k, v] of cacheMap) o[k] = v;
  await browser.storage.local.set({ cache: o });
}
function persistCache() {
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(writeCache, 1000);
}
function cachePut(key, val) {
  cacheMap.set(key, val);
  if (cacheMap.size > CACHE_MAX) {
    let drop = cacheMap.size - CACHE_MAX + 500;
    for (const k of cacheMap.keys()) { cacheMap.delete(k); if (--drop <= 0) break; }
  }
}

function today() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
async function getUsage() {
  const got = await browser.storage.local.get("usage");
  const u = got.usage;
  if (!u || u.date !== today()) return { date: today(), counts: {} };
  return u;
}
let usageLock = Promise.resolve();
function useQuota(engine, s) {
  const run = usageLock.then(async () => {
    const lim = ((s.limits && s.limits[engine]) | 0);
    const u = await getUsage();
    const c = u.counts[engine] || 0;
    if (lim > 0 && c >= lim) throw new EngineError("به سقف روزانهٔ این موتور رسیدید (" + lim + " درخواست).", { limit: true });
    u.counts[engine] = c + 1;
    await browser.storage.local.set({ usage: u });
  });
  usageLock = run.catch(() => {});
  return run;
}

/* ================= موتور گوگل (رایگان) ================= */
async function googleOne(text) {
  if (text.length > 1500) return null;
  const url = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=ar&tl=fa&dt=t&q=" + encodeURIComponent(text);
  let res;
  try { res = await fetch(url); }
  catch (e) { throw new EngineError("اتصال به گوگل برقرار نشد. اینترنت یا فیلترشکن را بررسی کنید."); }
  if (res.status === 429) throw new EngineError("گوگل موقتاً درخواست‌ها را محدود کرده است. کمی بعد دوباره امتحان کنید.");
  if (!res.ok) throw new EngineError("خطای گوگل (" + res.status + ")");
  const j = await res.json();
  const segs = Array.isArray(j && j[0]) ? j[0] : [];
  return segs.map((x) => (x && x[0]) || "").join("").trim() || null;
}
async function googleBatch(texts) {
  let firstErr = null;
  const out = await pool(texts, 4, async (t) => {
    try { return await googleOne(t); } catch (e) { firstErr = firstErr || e; return null; }
  });
  if (firstErr && out.every((x) => !x)) throw firstErr;
  return out;
}

/* ================= موتورهای هوش مصنوعی ================= */
const TECH_RULES =
  "TECHNICAL OUTPUT FORMAT (mandatory): the user message is a JSON array of strings. " +
  "Reply with ONLY a JSON array of strings with exactly the same length and order; item i is the translation of input item i. " +
  "Never merge, split, drop or reorder items. No markdown, no code fences, no commentary.";

function defaultPrompt(style) {
  const styleRule = style === "literal"
    ? "Translate literally and keep the word order of the Arabic as much as possible, so that a learner can see the sentence structure."
    : "Write natural, fluent Persian, the way a native speaker would say it, even if the word order differs from the Arabic.";
  return (
    "You translate the user-interface text of the Duolingo website from Arabic into Persian (Farsi). " +
    "The strings are UI labels, lesson instructions and example sentences. Each string is independent.\n" +
    styleRule + "\n" +
    "Keep digits, Latin words (the language being learned), names, emoji, punctuation and placeholders such as {name} or %s unchanged. " +
    "If a string contains no Arabic, return it unchanged. " +
    "Beware of Arabic words whose meaning differs from the similar-looking Persian word; translate the meaning intended in this context.\n" +
    "Use these fixed Duolingo terms:\n" + DuoGlossary.hintLines()
  );
}

function buildSystemPrompt(s) {
  const custom = s.useCustomPrompt && s.customPrompt && s.customPrompt.trim();
  return (custom ? s.customPrompt.trim() : defaultPrompt(s.style)) + "\n\n" + TECH_RULES;
}

function parseArray(raw) {
  if (!raw) return null;
  const t = String(raw).trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    const j = JSON.parse(t);
    if (Array.isArray(j)) return j;
    if (j && typeof j === "object") for (const v of Object.values(j)) if (Array.isArray(v)) return v;
  } catch (e) {
    const m = t.match(/\[[\s\S]*\]/);
    if (m) { try { const j = JSON.parse(m[0]); if (Array.isArray(j)) return j; } catch (e2) {} }
  }
  return null;
}

function httpError(status, msg) {
  msg = String(msg || "");
  if (status === 400 && /api key/i.test(msg)) return new EngineError("کلید API نامعتبر است.");
  if (status === 401) return new EngineError("کلید API نامعتبر است یا دسترسی ندارد (۴۰۱).");
  if (status === 403) return new EngineError("دسترسی رد شد (۴۰۳). کلید یا محدودیت‌های آن را بررسی کنید.");
  if (status === 404) return new EngineError("مدل یا آدرس پیدا نشد (۴۰۴). نام مدل و آدرس را بررسی کنید.");
  if (status === 429) return new EngineError("سهمیه تمام شده یا درخواست‌ها زیاد است (۴۲۹). کمی بعد دوباره امتحان کنید.");
  return new EngineError("خطای سرویس (" + status + "): " + msg.slice(0, 200));
}

function ensureConfigured(engine, s) {
  if (engine === "gemini") {
    if (!s.apiKeys.gemini) throw new EngineError("کلید API جمینای وارد نشده است.", { needKey: true });
  } else if (engine === "custom") {
    if (!s.baseUrl || !s.models.custom) throw new EngineError("آدرس API و نام مدل موتور سفارشی وارد نشده است.", { needKey: true });
  }
}

async function geminiCall(sys, list, s) {
  await useQuota("gemini", s);
  const url = "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(s.models.gemini) + ":generateContent";
  // عمداً temperature و مانند آن ارسال نمی‌شود: مدل‌های جدید Gemini آن‌ها را نمی‌پذیرند.
  const body = {
    systemInstruction: { parts: [{ text: sys }] },
    contents: [{ role: "user", parts: [{ text: JSON.stringify(list) }] }],
    generationConfig: { responseMimeType: "application/json" }
  };
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": s.apiKeys.gemini },
      body: JSON.stringify(body)
    });
  } catch (e) { throw new EngineError("اتصال به Gemini برقرار نشد. اینترنت یا فیلترشکن را بررسی کنید."); }
  let data = null;
  try { data = await res.json(); } catch (e) {}
  if (!res.ok) throw httpError(res.status, data && data.error && data.error.message);
  const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content &&
    data.candidates[0].content.parts) || [];
  const out = parts.filter((p) => !p.thought).map((p) => p.text || "").join("").trim();
  if (!out) throw new EngineError(data && data.promptFeedback && data.promptFeedback.blockReason
    ? "پاسخ توسط Gemini مسدود شد." : "پاسخ خالی از Gemini.");
  return out;
}

async function openaiCall(sys, list, s) {
  await useQuota("custom", s);
  const url = s.baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const headers = { "Content-Type": "application/json" };
  if (s.apiKeys.custom) headers.Authorization = "Bearer " + s.apiKeys.custom;
  const body = {
    model: s.models.custom,
    messages: [{ role: "system", content: sys }, { role: "user", content: JSON.stringify(list) }]
  };
  let res;
  try { res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) }); }
  catch (e) { throw new EngineError("اتصال به آدرس API برقرار نشد. در تنظیمات «تست» بزنید تا مجوز دسترسی به آن دامنه را بدهید."); }
  let data = null;
  try { data = await res.json(); } catch (e) {}
  if (!res.ok) throw httpError(res.status, data && data.error && (data.error.message || data.error));
  const out = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!out) throw new EngineError("پاسخ خالی از سرویس.");
  return out;
}

async function aiTranslate(engine, texts, s) {
  ensureConfigured(engine, s);
  const sys = buildSystemPrompt(s);
  async function attempt(list) {
    const raw = engine === "gemini" ? await geminiCall(sys, list, s) : await openaiCall(sys, list, s);
    const arr = parseArray(raw);
    if (arr && arr.length === list.length && arr.every((x) => typeof x === "string")) return arr;
    if (list.length === 1) throw new EngineError("خروجی JSON نامعتبر از مدل دریافت شد. پرامپت را ساده‌تر کنید.");
    const mid = list.length >> 1;
    const a = await attempt(list.slice(0, mid));
    const b = await attempt(list.slice(mid));
    return a.concat(b);
  }
  return attempt(texts);
}

async function runEngine(engine, texts, s) {
  if (engine === "google") return googleBatch(texts);
  return aiTranslate(engine, texts, s);
}

/* ================= خط لولهٔ اصلی ترجمه ================= */
function cachePrefix(s) {
  const engineId = s.engine === "google" ? "google" : s.engine + ":" + (s.models[s.engine] || "");
  const custom = s.useCustomPrompt && s.customPrompt && s.customPrompt.trim();
  const styleKey = s.engine === "google" ? "-" : (custom ? "cp" + hash(s.customPrompt) : s.style);
  return engineId + "|" + styleKey + "|";
}

async function translateBatch(texts) {
  const s = await DuoFa.getSettings();
  const results = new Array(texts.length).fill(null);
  const ai = s.engine !== "google";
  const direct = ai && s.aiDirect;
  const dict = (await browser.storage.local.get("userDict")).userDict || {};
  const cache = await loadCache();
  const prefix = cachePrefix(s);

  const missing = [];
  texts.forEach((t, i) => {
    if (dict[t]) { results[i] = dict[t]; return; }
    if (!direct) {
      const g = DuoGlossary.lookup(t);
      if (g) { results[i] = g; return; }
      const c = cache.get(prefix + t);
      if (c) { results[i] = c; return; }
    }
    missing.push(i);
  });
  if (!missing.length) return { ok: true, results };

  const need = [...new Set(missing.map((i) => texts[i]))];
  const got = new Map();
  let error = null;
  try {
    const outs = await runEngine(s.engine, need, s);
    need.forEach((t, k) => { if (outs[k]) got.set(t, outs[k]); });
  } catch (e) { error = e; }

  for (const i of missing) {
    const v = got.get(texts[i]);
    if (v) results[i] = v;
  }
  if (!direct && got.size) {
    for (const [t, v] of got) cachePut(prefix + t, v);
    persistCache();
  }
  return {
    ok: !error || got.size > 0,
    results,
    error: error ? error.message : null,
    needKey: !!(error && error.needKey)
  };
}

async function testEngine(engine) {
  const s = await DuoFa.getSettings();
  const sample = ["مرحبا، كيف حالك؟", "متابعة", "أنا أحب تعلم اللغة الإنجليزية"];
  try {
    const outs = await runEngine(engine, sample, s);
    if (!outs.some((x) => x)) return { ok: false, error: "پاسخی دریافت نشد." };
    return { ok: true, text: outs.map((o, i) => sample[i] + "  ←  " + (o || "—")).join("\n") };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/* ================= خروجی و ورودی کش ================= */
async function exportData() {
  const cache = await loadCache();
  const dict = (await browser.storage.local.get("userDict")).userDict || {};
  return {
    app: "LingoFa",
    format: 1,
    exportedAt: new Date().toISOString(),
    cache: Object.fromEntries(cache),
    userDict: dict
  };
}

function cleanMap(o) {
  const out = {};
  if (o && typeof o === "object" && !Array.isArray(o)) {
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === "string" && v && k.length <= 2500 && v.length <= 2500) out[k] = v;
    }
  }
  return out;
}

async function importData(data) {
  if (typeof data === "string") {
    try { data = JSON.parse(data); } catch (e) { return { ok: false, error: "متن یا فایل JSON معتبر نیست." }; }
  }
  if (!data || data.app !== "LingoFa" || (typeof data.cache !== "object" && typeof data.userDict !== "object")) {
    return { ok: false, error: "این فایل خروجی LingoFa نیست." };
  }
  const c = cleanMap(data.cache), d = cleanMap(data.userDict);
  const cache = await loadCache();
  for (const [k, v] of Object.entries(c)) cachePut(k, v);
  clearTimeout(cacheTimer);
  await writeCache();
  const dict = (await browser.storage.local.get("userDict")).userDict || {};
  Object.assign(dict, d);
  await browser.storage.local.set({ userDict: dict });
  return { ok: true, cache: Object.keys(c).length, userDict: Object.keys(d).length, total: cache.size };
}

async function cacheStats() {
  const cache = await loadCache();
  const dict = (await browser.storage.local.get("userDict")).userDict || {};
  return { cache: cache.size, userDict: Object.keys(dict).length };
}

/* ================= پیام‌ها ================= */
browser.runtime.onMessage.addListener((msg) => {
  if (!msg) return;
  switch (msg.type) {
    case "translateBatch": return translateBatch(msg.texts || []);
    case "testEngine": return testEngine(msg.engine);
    case "setCorrection": return (async () => {
      const got = await browser.storage.local.get("userDict");
      const dict = got.userDict || {};
      const fa = String(msg.fa || "").trim();
      if (fa) dict[msg.orig] = fa; else delete dict[msg.orig];
      await browser.storage.local.set({ userDict: dict });
      return { ok: true };
    })();
    case "getUsage": return getUsage();
    case "exportData": return exportData();
    case "importData": return importData(msg.data);
    case "cacheStats": return cacheStats();
    case "resetCache": return (async () => {
      cacheMap = new Map();
      await browser.storage.local.remove("cache");
      return { ok: true };
    })();
    case "openOptions": browser.runtime.openOptionsPage(); return;
  }
});
