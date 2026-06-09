// Polls ~/.agentlings/state/usage.json (via Tauri invoke) every N seconds and
// updates the usage bars at the bottom of the pet container.

const POLL_INTERVAL_MS = 5000;
const STALE_THRESHOLD_MS = 30 * 60 * 1000;  // daemon が 30 分以上更新してなければ stale
const KEYS = ["session", "weekly_all"];

let usageRowEl = null;
let statusEl = null;
let lastSerialized = "";

function readInvoke() {
  return window.__TAURI__?.core?.invoke || null;
}

function setBar(key, percent, resets) {
  const bar = usageRowEl.querySelector(`.usage-bar[data-key="${key}"]`);
  if (!bar) return;
  bar.querySelector(".usage-pct").textContent = `${percent}%`;
  bar.querySelector(".usage-reset").textContent = resets || "";
  const fill = bar.querySelector(".usage-fill");
  fill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
  fill.classList.toggle("warn", percent >= 70 && percent < 90);
  fill.classList.toggle("danger", percent >= 90);
}

function applyStatus(meta) {
  if (!statusEl) return;
  statusEl.classList.remove("status-fetching", "status-skipping", "status-stale", "status-unknown");
  const dot = statusEl.querySelector(".status-dot");
  const text = statusEl.querySelector(".status-text");
  if (!meta || !meta.last_action_at) {
    statusEl.classList.add("status-unknown");
    text.textContent = "未起動";
    statusEl.title = "usage daemon が未起動です";
    return;
  }
  const ageMs = Date.now() - Date.parse(meta.last_action_at);
  if (Number.isNaN(ageMs) || ageMs > STALE_THRESHOLD_MS) {
    statusEl.classList.add("status-stale");
    text.textContent = "停止";
    statusEl.title = `usage daemon が ${Math.round(ageMs / 60000)} 分以上更新していません`;
    return;
  }
  if (meta.last_action === "skipped") {
    statusEl.classList.add("status-skipping");
    text.textContent = "待機";
    statusEl.title = "全セッションがアイドル中 — daemon は /usage をスキップしてコスト発生なし";
  } else {
    statusEl.classList.add("status-fetching");
    text.textContent = "監視中";
    statusEl.title = `直近の取得: ${meta.last_action_at}`;
  }
}

function applyUsage(data) {
  if (!usageRowEl) return;
  let anyValue = false;
  for (const key of KEYS) {
    const d = data && data[key];
    if (!d || d.percent == null) continue;
    setBar(key, d.percent, d.resets);
    anyValue = true;
  }
  applyStatus(data ? data.meta : null);
  // Show row whenever we have either a value OR a meta (so the daemon dot is
  // visible even before the first successful fetch).
  const hasMeta = !!(data && data.meta && data.meta.last_action_at);
  const wasEmpty = usageRowEl.classList.contains("usage-empty");
  const nowEmpty = !anyValue && !hasMeta;
  usageRowEl.classList.toggle("usage-empty", nowEmpty);
  if (wasEmpty !== nowEmpty) {
    // visibility flipped -> ask pet container to recompute window size
    window.dispatchEvent(new CustomEvent("agentlings-usage-visibility-changed"));
  }
}

async function pollOnce() {
  const invoke = readInvoke();
  if (!invoke) return;
  try {
    const text = await invoke("read_usage_json");
    if (!text) {
      usageRowEl.classList.add("usage-empty");
      return;
    }
    if (text === lastSerialized) return;
    lastSerialized = text;
    const data = JSON.parse(text);
    applyUsage(data);
  } catch {
    // ignore - file may not exist yet
  }
}

export function initUsage() {
  usageRowEl = document.getElementById("usage-row");
  statusEl = document.getElementById("usage-status");
  if (!usageRowEl) return;
  pollOnce();
  setInterval(pollOnce, POLL_INTERVAL_MS);
}

export function isUsageVisible() {
  return usageRowEl && !usageRowEl.classList.contains("usage-empty");
}
