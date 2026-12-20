"use strict";
const $ = (id) => document.getElementById(id);
let S;

function refreshUi() {
  $("enabled").checked = S.enabled;
  document.querySelectorAll('input[name="engine"]').forEach((r) => { r.checked = r.value === S.engine; });
  document.querySelectorAll('input[name="style"]').forEach((r) => { r.checked = r.value === S.style; });
  $("hoverOriginal").checked = S.hoverOriginal;
  $("useVazirmatn").checked = S.useVazirmatn;
  $("aiDirect").checked = S.aiDirect;
  const ai = S.engine !== "google";
  $("styleBox").hidden = !ai;
  $("directRow").hidden = !ai;
  const missing =
    (S.engine === "gemini" && !S.apiKeys.gemini) ||
    (S.engine === "custom" && (!S.baseUrl || !S.models.custom));
  $("keyWarning").hidden = !missing;
}

// فقط یک فیلد را روی تنظیمات تازه می‌نویسیم تا با صفحهٔ تنظیمات هم‌زمان خراب نشود
async function setField(key, value) {
  const fresh = await DuoFa.getSettings();
  fresh[key] = value;
  S = fresh;
  await DuoFa.saveSettings(S);
  refreshUi();
}

function say(text, ok) { const m = $("retryMsg"); m.textContent = text; m.className = "result " + (ok ? "ok" : "err"); }

async function retry() {
  say("در حال تلاش…", true);
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error("no tab");
    const r = await browser.tabs.sendMessage(tab.id, { type: "retry" });
    if (!r) say("پاسخی از صفحه نیامد.", false);
    else if (r.off) say("افزونه خاموش است؛ اول آن را روشن کنید.", false);
    else if (r.queued > 0) say("✔ " + r.queued + " متن برای ترجمه فرستاده شد.", true);
    else say("چیز تازه‌ای برای ترجمه پیدا نشد؛ شاید همه‌چیز ترجمه شده است.", true);
  } catch (e) {
    say("این تب دولینگو نیست، یا باید صفحه را یک‌بار با F5 تازه کنید.", false);
  }
}

(async () => {
  S = await DuoFa.getSettings();
  refreshUi();
  $("enabled").addEventListener("change", (e) => setField("enabled", e.target.checked));
  document.querySelectorAll('input[name="engine"]').forEach((r) =>
    r.addEventListener("change", (e) => { if (e.target.checked) setField("engine", e.target.value); }));
  document.querySelectorAll('input[name="style"]').forEach((r) =>
    r.addEventListener("change", (e) => { if (e.target.checked) setField("style", e.target.value); }));
  for (const id of ["hoverOriginal", "useVazirmatn", "aiDirect"]) {
    $(id).addEventListener("change", (e) => setField(id, e.target.checked));
  }
  $("retry").addEventListener("click", retry);
  $("openOptions").addEventListener("click", () => { browser.runtime.openOptionsPage(); window.close(); });
})();
