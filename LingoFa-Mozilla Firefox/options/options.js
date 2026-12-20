"use strict";
const $ = (id) => document.getElementById(id);
const D = DuoFa.DEFAULTS;
let S;

/* ---------- اتصال کنترل‌ها به تنظیمات ---------- */
const B = [
  { id: "enabled", path: "enabled", kind: "bool" },
  { name: "engine", path: "engine", kind: "radio" },
  { name: "style", path: "style", kind: "radio" },
  { id: "hoverOriginal", path: "hoverOriginal", kind: "bool" },
  { id: "useVazirmatn", path: "useVazirmatn", kind: "bool" },
  { id: "aiDirect", path: "aiDirect", kind: "bool" },
  { id: "key-gemini", path: "apiKeys.gemini", kind: "text" },
  { id: "model-gemini", path: "models.gemini", kind: "text", def: D.models.gemini },
  { id: "limit-gemini", path: "limits.gemini", kind: "int", min: 0, max: 1000000, def: 0 },
  { id: "baseurl-custom", path: "baseUrl", kind: "text" },
  { id: "key-custom", path: "apiKeys.custom", kind: "text" },
  { id: "model-custom", path: "models.custom", kind: "text" },
  { id: "limit-custom", path: "limits.custom", kind: "int", min: 0, max: 1000000, def: 0 },
  { id: "useCustomPrompt", path: "useCustomPrompt", kind: "bool" },
  { id: "customPrompt", path: "customPrompt", kind: "raw" },
  { id: "batchSize", path: "batchSize", kind: "int", min: 1, max: 100, def: 25 },
  { id: "debounceMs", path: "debounceMs", kind: "int", min: 50, max: 3000, def: 300 }
];

const getPath = (o, p) => p.split(".").reduce((a, k) => (a == null ? a : a[k]), o);
function setPath(o, p, v) {
  const ks = p.split(".");
  const last = ks.pop();
  const t = ks.reduce((a, k) => (a[k] = a[k] || {}), o);
  t[last] = v;
}

function readControl(b) {
  if (b.kind === "radio") { const r = document.querySelector('input[name="' + b.name + '"]:checked'); return r ? r.value : getPath(S, b.path); }
  const el = $(b.id);
  if (b.kind === "bool") return el.checked;
  if (b.kind === "raw") return el.value;
  if (b.kind === "int") {
    const v = parseInt(el.value, 10);
    return Number.isFinite(v) ? Math.min(b.max, Math.max(b.min, v)) : b.def;
  }
  const v = el.value.trim();
  return v || b.def || "";
}
function writeControl(b, val) {
  if (b.kind === "radio") { document.querySelectorAll('input[name="' + b.name + '"]').forEach((r) => { r.checked = r.value === val; }); return; }
  const el = $(b.id);
  if (b.kind === "bool") el.checked = !!val; else el.value = val == null ? "" : val;
}

function fill() {
  for (const b of B) writeControl(b, getPath(S, b.path));
  $("customPrompt").disabled = !S.useCustomPrompt;
}

/* فقط فیلدی که کاربر عوض کرده روی تنظیمات تازه نوشته می‌شود تا با پاپ‌آپ تداخل نکند */
let dirty = {}, saveTimer = null;
function onChange(b) {
  dirty[b.path] = readControl(b);
  if (b.id === "useCustomPrompt") $("customPrompt").disabled = !dirty[b.path];
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 350);
}
async function flushSave() {
  const changes = dirty; dirty = {};
  const fresh = await DuoFa.getSettings();
  for (const p of Object.keys(changes)) setPath(fresh, p, changes[p]);
  S = fresh;
  await DuoFa.saveSettings(S);
  $("saveNote").textContent = "ذخیره شد ✓";
}

function show(id, text, ok) { const el = $(id); el.textContent = text; el.className = "result " + (ok ? "ok" : "err"); }

/* ---------- آمار مصرف و کش ---------- */
async function refreshUsage() {
  const u = await browser.runtime.sendMessage({ type: "getUsage" });
  const c = (u && u.counts) || {};
  $("usageToday").textContent = "درخواست‌های امروز — Gemini: " + (c.gemini || 0) + " | سفارشی: " + (c.custom || 0);
}
async function refreshStats() {
  const st = await browser.runtime.sendMessage({ type: "cacheStats" });
  if (st) $("cacheStats").textContent = "ترجمه‌های ذخیره‌شده: " + st.cache.toLocaleString("fa") + "  |  اصلاحات دستی: " + st.userDict.toLocaleString("fa");
}

/* ---------- تست موتورها ---------- */
async function test(engine) {
  const rid = "result-" + engine;
  // درخواست مجوز دامنه باید مستقیماً در رویدادِ کلیک و پیش از هر await انجام شود
  let perm = Promise.resolve(true);
  if (engine === "custom") {
    try { perm = browser.permissions.request({ origins: [new URL($("baseurl-custom").value.trim()).origin + "/*"] }); }
    catch (e) { show(rid, "✖ آدرس API معتبر نیست.", false); return; }
  }
  clearTimeout(saveTimer);
  await flushSave();
  if (!(await perm)) { show(rid, "✖ مجوز دسترسی به آن دامنه داده نشد.", false); return; }
  show(rid, "در حال تست…", true);
  const r = await browser.runtime.sendMessage({ type: "testEngine", engine });
  if (r && r.ok) show(rid, "✔ کار می‌کند:\n" + r.text, true);
  else show(rid, "✖ " + ((r && r.error) || "خطای ناشناخته"), false);
  refreshUsage();
}

/* ---------- خروجی و ورودی کش ---------- */
async function getExport() {
  const data = await browser.runtime.sendMessage({ type: "exportData" });
  return JSON.stringify(data);
}
async function exportFile() {
  const text = await getExport();
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "LingoFa-cache-" + new Date().toISOString().slice(0, 10) + ".json";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  show("cacheMsg", "فایل کش آماده شد و دانلود می‌شود.", true);
}
async function exportCopy() {
  const text = await getExport();
  try {
    await navigator.clipboard.writeText(text);
    show("cacheMsg", "کش در کلیپ‌بورد کپی شد (" + Math.round(text.length / 1024).toLocaleString("fa") + " کیلوبایت).", true);
  } catch (e) {
    const ta = $("pasteBox"); ta.value = text; ta.select();
    show("cacheMsg", "کپی خودکار ممکن نشد؛ متن در کادر پایین گذاشته شد، آن را دستی کپی کنید.", false);
  }
}
async function doImport(data) {
  const r = await browser.runtime.sendMessage({ type: "importData", data });
  if (r && r.ok) {
    show("cacheMsg", "✔ وارد شد: " + r.cache.toLocaleString("fa") + " ترجمه و " + r.userDict.toLocaleString("fa") + " اصلاح دستی.", true);
    refreshStats();
  } else show("cacheMsg", "✖ " + ((r && r.error) || "وارد کردن ناموفق بود."), false);
}

(async () => {
  S = await DuoFa.getSettings();
  fill();
  $("ver").textContent = "نسخهٔ " + browser.runtime.getManifest().version;
  refreshUsage();
  refreshStats();

  for (const b of B) {
    const els = b.kind === "radio" ? document.querySelectorAll('input[name="' + b.name + '"]') : [$(b.id)];
    els.forEach((el) => {
      el.addEventListener("input", () => onChange(b));
      el.addEventListener("change", () => onChange(b));
    });
  }
  // اگر تنظیمات از پاپ‌آپ عوض شد، همین صفحه هم به‌روز شود
  browser.storage.onChanged.addListener((ch, area) => {
    if (area === "local" && ch.settings && !saveTimer) {
      S = DuoFa.merge(D, ch.settings.newValue);
      fill();
    }
  });

  $("showKey").addEventListener("change", (e) => {
    const t = e.target.checked ? "text" : "password";
    $("key-gemini").type = t; $("key-custom").type = t;
  });
  $("test-google").addEventListener("click", () => test("google"));
  $("test-gemini").addEventListener("click", () => test("gemini"));
  $("test-custom").addEventListener("click", () => test("custom"));

  $("resetPrompt").addEventListener("click", () => {
    $("useCustomPrompt").checked = false;
    $("customPrompt").value = "";
    onChange(B.find((x) => x.id === "useCustomPrompt"));
    onChange(B.find((x) => x.id === "customPrompt"));
  });

  $("exportFile").addEventListener("click", exportFile);
  $("exportCopy").addEventListener("click", exportCopy);
  $("importFileBtn").addEventListener("click", () => $("importFile").click());
  $("importFile").addEventListener("change", async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    doImport(await f.text());
  });
  $("importPaste").addEventListener("click", () => {
    const t = $("pasteBox").value.trim();
    if (!t) { show("cacheMsg", "ابتدا متن کش را بچسبانید.", false); return; }
    doImport(t);
  });
  $("resetCache").addEventListener("click", async () => {
    if (!confirm("کش ترجمه‌ها پاک شود؟ اصلاحات دستی حفظ می‌شوند.")) return;
    await browser.runtime.sendMessage({ type: "resetCache" });
    show("cacheMsg", "کش ترجمه‌ها پاک شد.", true);
    refreshStats();
  });
})();
