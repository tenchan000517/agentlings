import { t } from "./i18n.js";
import {
  STATE_IDLE, STATE_ERROR, STATE_SUCCESS, STATE_SESSION_END, STATE_SLEEPING,
  TRANSIENT_DURATION, SESSION_TIMEOUT, IDLE_TO_SLEEP_TIMEOUT, LIVENESS_RECHECK_INTERVAL,
  LABEL_CHARS,
  stateForEvent,
} from "./states.js";
import { getCharacterForState } from "./themes.js";
import { isUsageVisible } from "./usage.js";

// ── App State ────────────────────────────────────────
let sessions = {};
let labelIndex = 0;
let transientTimers = {};
let quietMode = localStorage.getItem("agentlings-quiet") === "true";

// ── Session label from cwd ───────────────────────────
// The label under each character is the project folder name (basename of the
// session's cwd). Falls back to A, B, C… when the cwd is unknown.
function deriveRoleLabel(cwd, fallbackIdx) {
  if (!cwd) return LABEL_CHARS[fallbackIdx % LABEL_CHARS.length];
  const parts = String(cwd).replace(/\\/g, "/").replace(/\/+$/, "").split("/").filter(Boolean);
  return parts[parts.length - 1] || LABEL_CHARS[fallbackIdx % LABEL_CHARS.length];
}

export function isQuietMode() { return quietMode; }
export function setQuietMode(val) {
  quietMode = val;
  localStorage.setItem("agentlings-quiet", String(val));
}

// ── DOM Refs ─────────────────────────────────────────
const emojiEl = document.getElementById("emoji");
const emojiRowEl = document.getElementById("emoji-row");
const attachToastEl = document.getElementById("attach-toast");

// ── Attach-command toast ─────────────────────────────
// Lives outside #emoji-row so refreshDisplay() (which rebuilds the row on every
// hook event) never wipes it. Auto-hides after 10s, but stays put while the
// mouse is over it so the user can select / copy without it vanishing.
const ATTACH_TOAST_DURATION = 10000;
let attachToastTimer = null;

function scheduleToastHide() {
  if (attachToastTimer) clearTimeout(attachToastTimer);
  attachToastTimer = setTimeout(() => {
    attachToastEl.classList.add("hidden");
    attachToastTimer = null;
  }, ATTACH_TOAST_DURATION);
}

function showAttachToast(text, copy) {
  if (!attachToastEl) return;
  attachToastEl.textContent = text;
  attachToastEl.classList.remove("hidden");
  if (copy) {
    // best-effort clipboard copy; selectable text is the fallback
    try { navigator.clipboard?.writeText(text); } catch {}
  }
  scheduleToastHide();
}

if (attachToastEl) {
  // Selecting text here must NOT drag the window or count as a pet click,
  // and must NOT dismiss the toast (that's what made it hard to copy).
  attachToastEl.addEventListener("mousedown", e => e.stopPropagation());
  // Pause the auto-hide while the user is hovering / selecting.
  attachToastEl.addEventListener("mouseenter", () => {
    if (attachToastTimer) { clearTimeout(attachToastTimer); attachToastTimer = null; }
  });
  attachToastEl.addEventListener("mouseleave", () => {
    if (!attachToastEl.classList.contains("hidden")) scheduleToastHide();
  });
}

// ── Right-click menu helpers ─────────────────────────
// The menu itself is the app's native Tauri menu (main.js). These helpers back
// its two extra actions: drop a pet from the list, and bring every open VS Code
// window to the front.

// Resolve the pet (if any) that a right-click landed on, from the DOM.
export function petInfoFromEventTarget(target) {
  const unit = target?.closest?.(".emoji-unit");
  if (!unit) return null;
  const id = unit.dataset.sessionId;
  return { id, cwd: unit.dataset.cwd || "", label: sessions[id]?.label || "session" };
}

// Remove a session from the list. If it is still live it reappears on its next
// hook event; a closed one stays gone.
export function removeSessionById(id) {
  if (sessions[id]) {
    delete sessions[id];
    if (transientTimers[id]) { clearTimeout(transientTimers[id]); delete transientTimers[id]; }
    refreshDisplay();
  }
}

// Restore + bring every open VS Code window to the front (Windows only).
export async function focusAllVSCode() {
  try {
    const { invoke } = window.__TAURI__.core;
    const n = await invoke("focus_all_vscode");
    showAttachToast(`Brought ${n} VS Code window(s) to front`, false);
  } catch (e) {
    showAttachToast("Could not focus VS Code windows", false);
  }
}

// ── Session Management ───────────────────────────────
function getOrCreateSession(sessionId, cwd) {
  if (!sessions[sessionId]) {
    const label = deriveRoleLabel(cwd, labelIndex);
    labelIndex++;
    // Collapse stale duplicates: if another session with the same cwd exists,
    // it represents an older terminal that has since been replaced. Drop it.
    if (cwd) {
      for (const oldId of Object.keys(sessions)) {
        if (oldId !== sessionId && sessions[oldId].cwd === cwd) {
          delete sessions[oldId];
          if (transientTimers[oldId]) {
            clearTimeout(transientTimers[oldId]);
            delete transientTimers[oldId];
          }
        }
      }
    }
    sessions[sessionId] = {
      id: sessionId,
      label,
      cwd: cwd || "",
      state: STATE_IDLE,
      lastSeen: Date.now(),
      subagentCount: 0,
      tmuxBacked: null,        // null=unknown; determined at session start (+ liveness checks)
      lastLivenessCheck: 0,    // throttles the lazy tmux check
    };
  } else if (cwd && !sessions[sessionId].cwd) {
    sessions[sessionId].cwd = cwd;
    sessions[sessionId].label = deriveRoleLabel(cwd, labelIndex);
  }
  return sessions[sessionId];
}

function normCwd(cwd) {
  return String(cwd || "").replace(/\\/g, "/").replace(/\/+$/, "");
}

// When a pet first appears, classify it once: is it backed by a live tmux
// session right now? At session start the tmux session is guaranteed up, so this
// reliably tells a tmux worker (tmuxBacked=true → removable when it later closes)
// from a non-tmux session like a non-tmux process (false → never auto-removed). Debounced so a
// burst of session starts costs a single tmux query. Runs on activity, not idle.
let backingCheckTimer = null;
function scheduleBackingCheck() {
  if (backingCheckTimer) return;
  backingCheckTimer = setTimeout(async () => {
    backingCheckTimer = null;
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke) return;
    try {
      const live = new Set(((await invoke("live_session_cwds")) || []).map(normCwd));
      for (const s of Object.values(sessions)) {
        if (s.tmuxBacked === null || s.tmuxBacked === undefined) {
          s.tmuxBacked = !!(s.cwd && live.has(normCwd(s.cwd)));
        }
      }
    } catch {
      // tmux query failed — leave as unknown; a later liveness check can still set it
    }
  }, 2000);
}

let cleanupInFlight = false;

// Runs on an interval. Two stages:
//  1. Mark long-idle sessions as sleeping (💤) — purely visual, no tmux query.
//  2. For sleeping sessions only, lazily verify liveness via tmux (one query,
//     throttled to LIVENESS_RECHECK_INTERVAL). A session is removed ONLY when we
//     have positive evidence it was once live in tmux and is now gone — so a
//     session we could never confirm in tmux (e.g. a non-tmux process, run outside tmux) is
//     never wrongly removed. Active sessions never become candidates, so when
//     everything is busy/idle-but-recent we never query tmux at all.
export async function cleanupSessions() {
  if (cleanupInFlight) return;
  const now = Date.now();
  let changed = false;

  for (const id of Object.keys(sessions)) {
    const idle = now - sessions[id].lastSeen;
    if (idle > IDLE_TO_SLEEP_TIMEOUT && sessions[id].state.stateId !== "sleeping") {
      sessions[id].state = STATE_SLEEPING;
      changed = true;
    }
  }

  const due = Object.values(sessions).filter(s =>
    (now - s.lastSeen) > IDLE_TO_SLEEP_TIMEOUT &&
    (now - (s.lastLivenessCheck || 0)) > LIVENESS_RECHECK_INTERVAL
  );

  if (due.length > 0) {
    cleanupInFlight = true;
    for (const s of due) s.lastLivenessCheck = now;  // throttle regardless of outcome
    try {
      const invoke = window.__TAURI__?.core?.invoke;
      if (invoke) {
        const liveList = await invoke("live_session_cwds");
        const live = new Set((liveList || []).map(normCwd));
        for (const s of due) {
          if (s.cwd && live.has(normCwd(s.cwd))) {
            s.tmuxBacked = true;                 // confirmed alive in tmux
          } else if (s.tmuxBacked) {
            // was a live tmux session, now gone → the session closed
            delete sessions[s.id];
            if (transientTimers[s.id]) {
              clearTimeout(transientTimers[s.id]);
              delete transientTimers[s.id];
            }
            changed = true;
          }
          // else: never confirmed in tmux (e.g. a non-tmux process) → keep, never remove
        }
      }
    } catch {
      // tmux query failed — keep everything; retry next cycle
    } finally {
      cleanupInFlight = false;
    }
  }

  if (changed) refreshDisplay();
}

// Events coming from agentlings' own helper sessions (e.g. the optional usage
// daemon, which lives under ~/.agentlings) must NOT spawn a pet.
function isInternalCwd(cwd) {
  if (!cwd) return false;
  const norm = String(cwd).replace(/\\/g, "/").toLowerCase();
  return norm.includes("/.agentlings");
}

// ── Event Processing ─────────────────────────────────
export function handleEvent(event) {
  const eventCwd = event.cwd || event.working_directory || "";
  if (isInternalCwd(eventCwd)) return;  // ignore agentlings's own helper sessions

  // Subagents (Task tool / specialized agents) fire hooks with their own
  // session_id. Fold them back into the parent session so we don't spawn
  // a new pet for every subagent.
  const sessionId =
    event.parent_session_id ||
    event.parentSessionId ||
    event.session_id ||
    "unknown";
  const hookEvent = event.hook_event_name || "";
  const newState = stateForEvent(event);

  // Quiet mode: only react to Stop, Notification, errors, SessionEnd, PostToolUseFailure, TaskCompleted
  if (quietMode && hookEvent === "PreToolUse") return;
  if (quietMode && hookEvent === "PostToolUse") {
    const resp = event.tool_response;
    const isError = resp && typeof resp === "object" && resp.success === false;
    if (!isError) return;
  }
  if (quietMode && (hookEvent === "SessionStart" || hookEvent === "SubagentStart" || hookEvent === "SubagentStop")) return;

  const isNewSession = !sessions[sessionId];
  const session = getOrCreateSession(sessionId, event.cwd || event.working_directory);
  session.state = newState;
  session.lastSeen = Date.now();
  if (isNewSession) scheduleBackingCheck();

  // Track subagent count for parent session
  if (hookEvent === "SubagentStart") {
    session.subagentCount = (session.subagentCount || 0) + 1;
  } else if (hookEvent === "SubagentStop") {
    session.subagentCount = Math.max(0, (session.subagentCount || 0) - 1);
  }

  // Clear any existing transient timer for this session
  if (transientTimers[sessionId]) {
    clearTimeout(transientTimers[sessionId]);
    delete transientTimers[sessionId];
  }

  // Schedule return to idle for transient states
  if (hookEvent === "PostToolUse") {
    const resp = event.tool_response;
    const isError = resp && typeof resp === "object" && resp.success === false;
    const delay = isError ? TRANSIENT_DURATION.error : TRANSIENT_DURATION.success;
    transientTimers[sessionId] = setTimeout(() => returnToIdle(sessionId), delay);
  } else if (hookEvent === "Stop") {
    transientTimers[sessionId] = setTimeout(() => returnToIdle(sessionId), TRANSIENT_DURATION.stop);
  } else if (hookEvent === "PostToolUseFailure") {
    transientTimers[sessionId] = setTimeout(() => returnToIdle(sessionId), TRANSIENT_DURATION.error);
  } else if (hookEvent === "SessionStart") {
    transientTimers[sessionId] = setTimeout(() => returnToIdle(sessionId), TRANSIENT_DURATION.sessionStart);
  } else if (hookEvent === "SessionEnd") {
    transientTimers[sessionId] = setTimeout(() => {
      delete sessions[sessionId];
      delete transientTimers[sessionId];
      refreshDisplay();
    }, TRANSIENT_DURATION.sessionEnd);
  } else if (hookEvent === "SubagentStop") {
    transientTimers[sessionId] = setTimeout(() => returnToIdle(sessionId), TRANSIENT_DURATION.success);
  } else if (hookEvent === "TaskCompleted") {
    transientTimers[sessionId] = setTimeout(() => returnToIdle(sessionId), TRANSIENT_DURATION.taskDone);
  }

  refreshDisplay();
}

function returnToIdle(sessionId) {
  delete transientTimers[sessionId];
  if (sessions[sessionId]) {
    if (Date.now() - sessions[sessionId].lastSeen >= 1000) {
      sessions[sessionId].state = STATE_IDLE;
      refreshDisplay();
    }
  }
}

// ── Character Rendering ──────────────────────────────
function renderCharacterInto(el, stateObj, charKey) {
  const char = getCharacterForState(stateObj, charKey);
  if (char.type === "image") {
    el.textContent = "";
    let img = el.querySelector("img");
    if (!img) {
      img = document.createElement("img");
      el.appendChild(img);
    }
    img.src = char.content;
    img.alt = stateObj.stateId || "";
  } else {
    // emoji
    const img = el.querySelector("img");
    if (img) img.remove();
    el.textContent = char.content;
  }
}

// ── Window auto-resize ───────────────────────────────
const PET_WIDTH = 150;
const PET_GAP = 8;
const ROW_HEIGHT = 230;
const PADDING_X = 52;
const PADDING_Y = 40;
const MIN_PETS = 4;
const MAX_PETS_PER_ROW = 6;

const USAGE_ROW_HEIGHT = 56;

function calcTargetSize(petCount) {
  const widthBasis = Math.max(MIN_PETS, Math.min(petCount, MAX_PETS_PER_ROW));
  const rows = Math.max(1, Math.ceil(petCount / MAX_PETS_PER_ROW));
  const targetW = PET_WIDTH * widthBasis + PET_GAP * (widthBasis - 1) + PADDING_X;
  const usageH = isUsageVisible() ? USAGE_ROW_HEIGHT : 0;
  const targetH = ROW_HEIGHT * rows + PADDING_Y + usageH;
  return { targetW, targetH };
}

async function adjustWindowSize(petCount) {
  const { targetW, targetH } = calcTargetSize(petCount);
  try {
    const tw = window.__TAURI__?.window;
    if (!tw) return;
    const win = tw.getCurrentWindow();
    const cur = await win.outerSize();
    const scale = (await win.scaleFactor?.()) || 1;
    const curLogical = { w: cur.width / scale, h: cur.height / scale };
    if (Math.abs(curLogical.w - targetW) > 10 || Math.abs(curLogical.h - targetH) > 10) {
      await win.setSize(new tw.LogicalSize(targetW, targetH));
      // Wait one frame to let layout settle before downstream draws
      await new Promise(r => requestAnimationFrame(r));
    }
  } catch {}
}

// ── Display ──────────────────────────────────────────
export async function refreshDisplay() {
  // Show every tracked session. Closed sessions are removed explicitly by the
  // tmux liveness check in cleanupSessions; sleeping ones stay visible (💤).
  const active = Object.values(sessions);

  // Resize window FIRST so the new layout has room before children are drawn
  await adjustWindowSize(Math.max(1, active.length));

  emojiRowEl.innerHTML = "";

  if (active.length === 0) {
    // No sessions: show default idle emoji (single, no label, no bubble)
    emojiRowEl.appendChild(emojiEl);
    renderCharacterInto(emojiEl, STATE_IDLE);
    emojiEl.className = "state-idle";
    emojiEl.style.display = "";
    return;
  }

  emojiEl.style.display = "none";

  active.forEach(s => {
    const unit = document.createElement("div");
    unit.className = "emoji-unit";
    unit.dataset.cwd = s.cwd || "";
    unit.dataset.sessionId = s.id;
    // Override the container's drag-region so clicks on a pet are real clicks.
    unit.setAttribute("data-tauri-drag-region", "false");
    unit.style.cursor = "pointer";

    // Click → open/focus VS Code at this session's cwd (as before) AND show its
    // `tmux attach` command in a toast (copied to the clipboard). Attaching works
    // from any terminal and tmux allows multiple clients, so the user can pick up
    // the session anywhere.
    unit.addEventListener("click", async () => {
      const cwd = s.cwd || "";
      if (!cwd) return;
      try {
        const { invoke } = window.__TAURI__.core;
        const cmd = await invoke("open_session", { cwd });
        showAttachToast(cmd, true);
      } catch (e) {
        // VS Code still opened; we just couldn't find a tmux session for it.
        const msg = typeof e === "string" ? e : "tmux セッションが見つかりません";
        showAttachToast(`⚠ ${msg}`, false);
      }
    });
    // Don't let the container's mousedown drag handler swallow our click
    unit.addEventListener("mousedown", e => e.stopPropagation());

    // Per-character bubble (above)
    const bubble = document.createElement("div");
    bubble.className = "pet-bubble";
    const bubbleText = getBubbleText(s.state);
    if (bubbleText) {
      bubble.textContent = bubbleText;
    } else {
      bubble.classList.add("hidden");
    }
    unit.appendChild(bubble);

    // Character (per-role image)
    const char = document.createElement("span");
    char.className = "emoji-char " + s.state.animClass;
    // Render by state from the active theme (no per-session character mapping).
    renderCharacterInto(char, s.state);
    unit.appendChild(char);

    // Label (below)
    const label = document.createElement("span");
    label.className = "emoji-label";
    const subCount = s.subagentCount || 0;
    label.textContent = subCount > 0 ? `${s.label} +サブ${subCount}` : s.label;
    unit.appendChild(label);

    emojiRowEl.appendChild(unit);
  });
}


function getBubbleText(state) {
  if (state.bubbleText) return state.bubbleText;
  if (state.bubbleKey) return t(state.bubbleKey, state.bubbleVars);
  return "";
}

export function resetSessions() {
  sessions = {};
  labelIndex = 0;
  for (const id of Object.keys(transientTimers)) {
    clearTimeout(transientTimers[id]);
  }
  transientTimers = {};
  refreshDisplay();
}
