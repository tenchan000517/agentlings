// ── i18n (JSON-based) ────────────────────────────────
// Add a new language: create locales/{code}.json and add to locales/index.json

let availableLangs = [];
let strings = {};       // { en: {...}, ko: {...} }
let currentLang = "en";

export async function initI18n() {
  // Force Japanese on first run; respect explicit user change after that
  const saved = localStorage.getItem("agentlings-lang");
  currentLang = saved || "ja";
  // Migrate legacy en/ko default to ja unless user explicitly picked
  if (!localStorage.getItem("agentlings-lang-explicit") && currentLang !== "ja") {
    currentLang = "ja";
  }

  // Load language manifest
  try {
    const res = await fetch("./locales/index.json");
    availableLangs = await res.json();
  } catch {
    availableLangs = [{ code: "en", name: "English" }];
  }

  // Load all locale files in parallel
  await Promise.all(
    availableLangs.map(async (lang) => {
      try {
        const res = await fetch(`./locales/${lang.code}.json`);
        strings[lang.code] = await res.json();
      } catch {
        strings[lang.code] = {};
      }
    })
  );

  // Fallback if saved lang doesn't exist
  if (!strings[currentLang]) {
    currentLang = strings.ja ? "ja" : "en";
  }
}

export function t(key, vars) {
  let text;
  if (strings[currentLang] && key in strings[currentLang]) {
    text = strings[currentLang][key];
  } else if (strings.ja && key in strings.ja) {
    text = strings.ja[key];
  } else if (strings.en && key in strings.en) {
    text = strings.en[key];
  } else {
    text = key;
  }
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replace(`{${k}}`, v);
    }
  }
  return text;
}

export function getLang() {
  return currentLang;
}

export function setLang(lang) {
  currentLang = lang;
  localStorage.setItem("agentlings-lang", currentLang);
  localStorage.setItem("agentlings-lang-explicit", "1");
}

export function getAvailableLangs() {
  return availableLangs;
}

export function updateMenuLabels() {
  document.querySelectorAll("[data-i18n]").forEach(el => {
    el.textContent = t(el.dataset.i18n);
  });
}
