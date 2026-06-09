// ── Theme System ─────────────────────────────────────

let themes = [];
let currentTheme = null;
let imageCache = {};
let loadedFontFace = null;

// Default CSS variable values (Claude style)
const DEFAULT_COLORS = {
  "--pet-bg-start": "#2a1810",
  "--pet-bg-end": "#1a1008",
  "--pet-accent": "217, 119, 74",
  "--pet-text": "#e8c4a8",
};

export async function initThemes() {
  try {
    const { invoke } = window.__TAURI__.core;
    themes = await invoke("list_themes");
  } catch {
    // Fallback: no themes available (dev mode without Tauri)
    themes = [];
  }

  // Restore saved theme
  const savedId = localStorage.getItem("agentlings-theme");
  const found = themes.find(t => t.id === savedId);
  if (found) {
    await setTheme(found.id);
  } else {
    // Prefer the built-in "default" theme; otherwise the first available one.
    const def = themes.find(t => t.id === "default") || themes[0] || null;
    if (def) {
      await setTheme(def.id);
    }
  }
}

export async function setTheme(id) {
  const theme = themes.find(t => t.id === id);
  if (!theme) return;

  currentTheme = theme;
  localStorage.setItem("agentlings-theme", id);

  // Preload images for image themes
  if (theme.type === "image") {
    await preloadThemeImages(theme);
  }

  applyThemeColors(theme);
  await applyThemeFont(theme);
}

// ── Colors ───────────────────────────────────────────
function applyThemeColors(theme) {
  const root = document.documentElement;
  const colors = theme.colors;

  if (colors) {
    if (colors.bgStart) root.style.setProperty("--pet-bg-start", colors.bgStart);
    if (colors.bgEnd) root.style.setProperty("--pet-bg-end", colors.bgEnd);
    if (colors.accent) root.style.setProperty("--pet-accent", colors.accent);
    if (colors.text) root.style.setProperty("--pet-text", colors.text);
  } else {
    // Reset to defaults
    for (const [key, val] of Object.entries(DEFAULT_COLORS)) {
      root.style.setProperty(key, val);
    }
  }
}

// ── Font ─────────────────────────────────────────────
async function applyThemeFont(theme) {
  const root = document.documentElement;

  // Remove previous custom font
  if (loadedFontFace) {
    document.fonts.delete(loadedFontFace);
    loadedFontFace = null;
  }

  if (!theme.font) {
    root.style.removeProperty("--pet-font");
    return;
  }

  // font can be a string (family name) or object { family, src }
  if (typeof theme.font === "string") {
    root.style.setProperty("--pet-font", theme.font);
    return;
  }

  if (theme.font.family && theme.font.src) {
    try {
      const { invoke } = window.__TAURI__.core;
      const dataUri = await invoke("get_theme_image", {
        themeId: theme.id,
        filename: theme.font.src,
      });
      const face = new FontFace(theme.font.family, `url(${dataUri})`);
      await face.load();
      document.fonts.add(face);
      loadedFontFace = face;
      root.style.setProperty("--pet-font", theme.font.family);
    } catch (e) {
      console.warn("[agentlings] Failed to load theme font:", e);
      root.style.removeProperty("--pet-font");
    }
  }
}

// ── Image Preloading ─────────────────────────────────
async function preloadThemeImages(theme) {
  const { invoke } = window.__TAURI__.core;
  const states = theme.states || {};

  // Load explicit state→src mappings
  for (const [stateId, stateConf] of Object.entries(states)) {
    if (!stateConf.src) continue;
    const cacheKey = `${theme.id}/${stateConf.src}`;
    if (imageCache[cacheKey]) continue;

    try {
      const dataUri = await invoke("get_theme_image", {
        themeId: theme.id,
        filename: stateConf.src,
      });
      imageCache[cacheKey] = dataUri;
    } catch (e) {
      console.warn(`[agentlings] Failed to load theme image: ${cacheKey}`, e);
    }
  }

}

// Map state → pose name (for per-character image lookup)
const STATE_TO_POSE = {
  idle: "front", read: "down", write: "down", bash: "walk",
  search: "down", task: "point", web: "walk", success: "point",
  error: "down", notification: "point", sessionStart: "point",
  sessionEnd: "front", subagent: "walk", taskDone: "point",
  stop: "front", sleeping: "sleep", unknown: "front",
};

async function ensureCharImageCached(charKey, poseName) {
  if (!currentTheme || currentTheme.type !== "image") return null;
  const filename = `${charKey}-${poseName}.png`;
  const cacheKey = `${currentTheme.id}/${filename}`;
  if (cacheKey in imageCache) return imageCache[cacheKey];
  try {
    const { invoke } = window.__TAURI__.core;
    const dataUri = await invoke("get_theme_image", {
      themeId: currentTheme.id,
      filename,
    });
    imageCache[cacheKey] = dataUri;
    return dataUri;
  } catch {
    imageCache[cacheKey] = null;
    return null;
  }
}

/**
 * @param {object} stateObj - State object with stateId field
 * @param {string} [charKey] - Optional character key for multi-character themes
 * @returns {{ type: "emoji"|"image", content: string }}
 */
export function getCharacterForState(stateObj, charKey) {
  const stateId = stateObj.stateId || "idle";
  const poseName = STATE_TO_POSE[stateId] || "front";

  // Optional per-character lookup: a theme may ship `<charKey>-<pose>.png` files
  // and a caller may pass a charKey to pick one. Unused by default (sessions
  // render purely by state) — kept as an extension point for multi-character
  // themes. Falls through to the state-based image below while loading/missing.
  if (currentTheme && currentTheme.type === "image" && charKey) {
    const filename = `${charKey}-${poseName}.png`;
    const cacheKey = `${currentTheme.id}/${filename}`;
    if (imageCache[cacheKey]) {
      return { type: "image", content: imageCache[cacheKey] };
    }
    ensureCharImageCached(charKey, poseName);  // lazy-load for next refresh
  }

  // Legacy state-based config (for state-based themes or no charKey)
  if (currentTheme && currentTheme.type === "image") {
    const stateConf = currentTheme.states?.[stateId];
    if (stateConf?.src) {
      const cacheKey = `${currentTheme.id}/${stateConf.src}`;
      if (imageCache[cacheKey]) {
        return { type: "image", content: imageCache[cacheKey] };
      }
    }
  }

  if (currentTheme && currentTheme.type === "emoji") {
    const stateConf = currentTheme.states?.[stateId];
    if (stateConf?.emoji) {
      return { type: "emoji", content: stateConf.emoji };
    }
  }

  return { type: "emoji", content: stateObj.emoji || "🤖" };
}

export function getThemes() {
  return themes;
}

export function getCurrentThemeId() {
  return currentTheme?.id || "default";
}
