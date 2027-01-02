(function () {
  "use strict";

  const root = document.getElementById("app-root");
  const params = new URLSearchParams(window.location.search);
  let activeView = params.get("view") === "pilot" ? "pilot" : "rater";
  let activeMode = activeView === "pilot" ? "pilot" : "live";

  // Detail visibility threshold: 3 native tiles (832px video + 1px border each side = 834px)
  // + 2*12px gaps + 2*14px stage padding = 2554px. Same breakpoint as the wide-screen text scale in styles.css.
  const NATIVE_3UP_MIN_WIDTH = 2554;

  // Inter-trial 50% grey adaptation curtain duration (700 ms per DESIGN-cosmos3-quant-human-test-2026-10-30.md:247)
  const INTER_TRIAL_CURTAIN_MS = 700;

  // Map Shift+1-3 (both key and code) to 0-based clip indices for Worst selection in 3-Up mode
  const SHIFT_DIGIT_MAP = {
    "!": 0,
    "@": 1,
    "#": 2,
    Digit1: 0,
    Digit2: 1,
    Digit3: 2,
  };

  function normalizeLayoutOverride(val) {
    if (val === "flip") return "flip";
    if (val === "3up") return "3up";
    if (val === "native") return "native";
    return null;
  }

  function normalizeZoomSetting(val) {
    if (val === "fit") return "fit";
    if (val === "1:1") return "1:1";
    if (val === "2x") return "2x";
    return "auto";
  }

  function matchAllowedLetter(st, raw) {
    if (!st || !Array.isArray(st.letters)) return null;
    const found = st.letters.find((l) => l === raw);
    return found || null;
  }

  // Layout override from URL (`?layout=flip` or `?layout=3up` or `?layout=native`) or automatic
  let manualLayoutOverride = normalizeLayoutOverride(params.get("layout")); // null = auto width detection
  const initialFlipParam = params.get("flip");
  let activeFlipLetter = initialFlipParam === "B" ? "B" : initialFlipParam === "C" ? "C" : "A";
  // "auto" follows the layout: native 3-up tiles are already 1:1, every other layout fits. "fit" | "1:1" | "2x" are manual.
  let activeZoom = normalizeZoomSetting(params.get("zoom"));
  let playbackSpeed = 1.0;
  let loopMode = "loop"; // "loop" | "bounce"

  // Session & Draft State
  let serverState = null;
  let currentGlobalIndex = null;

  // Per-item draft answers preserved across layout switches and resizes
  let draftBest = null;
  let draftWorst = null;
  let draftChoice = null;
  let draftQ2 = {};
  let draftLikert = {};
  let draftNotes = "";
  let firstPlayCompleted = false;
  let maxWatchedTime = 0;
  let videoElements = {};
  let isPlaying = true;
  let syncInterval = null;
  const BREAK_RECOMMENDED_SECONDS = 600; // 10:00 recommended rest on the break cards
  let breakSecondsRemaining = BREAK_RECOMMENDED_SECONDS;
  let breakTimerId = null;

  function formatBreakClock(totalSeconds) {
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return `${String(m).padStart(2, "0")} : ${String(s).padStart(2, "0")}`;
  }

  // Theme management
  const rawSavedTheme = localStorage.getItem("blindpanel_theme") || params.get("theme");
  let currentTheme = rawSavedTheme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", currentTheme);

  function toggleTheme() {
    currentTheme = currentTheme === "light" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", currentTheme);
    localStorage.setItem("blindpanel_theme", currentTheme);
    updateThemeButtons();
  }

  function updateThemeButtons() {
    const btns = document.querySelectorAll("[data-action='toggle-theme']");
    btns.forEach((b) => {
      b.setAttribute("aria-label", "Dark theme");
      b.setAttribute("aria-pressed", String(currentTheme === "dark"));
      b.textContent = currentTheme === "light" ? "Light / Dark" : "Dark / Light";
    });
  }

  function windowFitsNative3Up() {
    return window.innerWidth >= NATIVE_3UP_MIN_WIDTH;
  }

  // Three tiles side by side are native-size (1:1) whenever the window fits them; the scaled 3-up grid is only
  // for narrower windows that asked for 3-up, and the flip is the automatic fallback there.
  function computeEffective3ClipLayout() {
    if (manualLayoutOverride === "flip") return "flip";
    if (manualLayoutOverride === "3up") return windowFitsNative3Up() ? "native" : "3up";
    if (manualLayoutOverride === "native") return "native";
    return windowFitsNative3Up() ? "native" : "flip";
  }

  function computeEffectiveZoom(effLayout) {
    if (activeZoom !== "auto") return activeZoom;
    return effLayout === "native" ? "1:1" : "fit";
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  async function apiGet(url) {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(txt || `HTTP ${res.status}`);
    }
    return res.json();
  }

  async function apiPost(url, body) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  async function loadViewData() {
    activeMode = activeView === "pilot" ? "pilot" : "live";
    const reqIdx = params.get("item") != null ? `&global_index=${encodeURIComponent(params.get("item"))}` : "";
    const st = await apiGet(`/api/state?mode=${activeMode}${reqIdx}`);
    applyNewServerState(st);
  }

  function applyNewServerState(st) {
    const itemChanged = currentGlobalIndex !== st.global_index || (serverState && serverState.interstitial !== st.interstitial);
    serverState = st;

    if (itemChanged) {
      currentGlobalIndex = st.global_index;
      draftBest = null;
      draftWorst = null;
      draftChoice = st.choice_outcome || null;
      draftQ2 = Object.assign({}, st.q2_by_letter || {});
      draftLikert = Object.assign({}, st.likert_by_letter || {});
      draftNotes = st.notes || "";
      activeFlipLetter = (st.letters && st.letters[0]) || "A";

      // Restore Best/Worst draft if item already has ranks
      if (st.ranks_by_letter) {
        for (const [letKey, rnk] of Object.entries(st.ranks_by_letter)) {
          if (rnk === 1) draftBest = letKey;
          if (rnk === st.k) draftWorst = letKey;
        }
      }

      firstPlayCompleted = !st.require_full_play || Boolean(st.completed);
      maxWatchedTime = 0;
    }

    renderRaterOrPilotScreen();
    root.querySelector("h1")?.focus();
  }

  // ------------------------------------------------------------------
  // Rater & Pilot Screens (Interstitials + Active Rating Stage)
  // ------------------------------------------------------------------
  function renderRaterOrPilotScreen() {
    const st = serverState;
    if (!st) return;

    if (st.interstitial === "session_start") {
      renderSessionStartInterstitial(st);
      return;
    }
    if (st.interstitial === "rest_break" || st.interstitial === "block_break") {
      renderRestBreakInterstitial(st);
      return;
    }
    if (st.interstitial === "session_complete") {
      renderSessionCompleteInterstitial(st);
      return;
    }
    renderActiveRatingStage(st);
  }

  function renderPilotBannerIfNeeded(st) {
    if (st.mode !== "pilot") return "";
    return `
      <div class="pilot-banner" role="region" aria-label="Pilot Mode Isolated Recording Notice">
        <div class="pilot-banner-left">
          <span class="pilot-pill">⚠ PILOT MODE</span>
          <span>VERIFICATION PASS — RECORDED APART FROM LIVE ANSWERS</span>
        </div>
        <div class="pilot-banner-right mono">
          <span>Pilot Log Isolated</span>
          <span>|</span>
          <span>Live Session Untouched</span>
        </div>
      </div>`;
  }

  function renderSessionStartInterstitial(st) {
    const totalInBlock = st.block_total_items;
    const pct = Math.max(2, Math.round((1 / totalInBlock) * 100));
    root.innerHTML = `
      ${renderPilotBannerIfNeeded(st)}
      <header class="top-bar" role="banner">
        <div class="progress-cluster" aria-label="Session Progress">
          <span class="brand-title">blindpanel</span>
          <span class="badge mono">${escapeHtml(st.counter_label)}</span>
          <div class="progress-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${escapeHtml(st.progress_aria_label)}">
            <div class="progress-fill" style="width: ${pct}%;"></div>
          </div>
        </div>
        <div class="brand-group">
          <button type="button" class="btn btn-sm" data-action="toggle-theme">Light / Dark</button>
        </div>
      </header>

      <main class="content-single-card" role="main">
        <section class="panel-card" aria-labelledby="start-heading">
          <div style="display: flex; flex-direction: column; gap: 12px;">
            <div style="display: flex; align-items: center; justify-content: space-between;">
              <span class="badge badge-pass">Session Start</span>
              <span class="mono" style="font-size: calc(12px * var(--ui-scale)); color: var(--text-secondary);">${escapeHtml(st.counter_label)}</span>
            </div>

            <h1 tabindex="-1" id="start-heading">Practice items first</h1>

            <p style="color: var(--text-secondary); font-size: calc(13px * var(--ui-scale)); line-height: 1.48;">
              The opening practice items let you adjust to the video clips and playback controls, followed by the rest of the <strong>${escapeHtml(totalInBlock)} items</strong> in this session.
            </p>

            <div class="stat-grid">
              <div class="stat-box">
                <div class="stat-value">${escapeHtml(totalInBlock)} Items</div>
                <div class="stat-label">Total in this session</div>
              </div>
              <div class="stat-box">
                <div class="stat-value">${escapeHtml(st.k)} Clips (${escapeHtml(st.letters[0])}–${escapeHtml(st.letters[st.letters.length - 1])})</div>
                <div class="stat-label">Synchronized playback</div>
              </div>
              <div class="stat-box">
                <div class="stat-value">1 Full Play</div>
                <div class="stat-label">Required before picking</div>
              </div>
            </div>

            <div style="background: var(--bg-elevated); border: 1px solid var(--border-subtle); border-radius: 6px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; font-size: calc(12.5px * var(--ui-scale)); color: var(--text-secondary);">
              <div style="color: var(--text-primary); font-weight: 700;">What to expect during rating:</div>
              <div>• Watch the synchronized clips through at least one full loop before voting unlocks.</div>
              <div>• Pick the <strong>Best</strong> and <strong>Worst</strong> clip; on 3-clip items, the remaining clip is ranked second automatically.</div>
              <div>• On robot manipulation items, also answer how far the robot gets with the action within the 2.5 s clip (<strong>Yes / Partly / No</strong>).</div>
            </div>
          </div>

          <div style="display: flex; align-items: center; justify-content: space-between; border-top: 1px solid var(--border-subtle); padding-top: 10px;">
            <div class="progress-cluster">
              <div class="progress-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${escapeHtml(st.progress_aria_label)}">
                <div class="progress-fill" style="width: ${pct}%;"></div>
              </div>
              <span style="font-size: calc(12px * var(--ui-scale)); color: var(--text-secondary);">${escapeHtml(st.counter_label)} ready</span>
            </div>
            <button type="button" class="btn btn-primary" id="btn-begin-session" ${st.live_start_blocked ? "disabled" : ""}>
              ${st.live_start_blocked ? "🔒 Session Locked" : "Begin Session ↵"}
            </button>
          </div>
        </section>
      </main>
    `;
    updateThemeButtons();
    root.querySelectorAll("[data-action='toggle-theme']").forEach((b) => b.addEventListener("click", toggleTheme));
    const btnBegin = document.getElementById("btn-begin-session");
    if (btnBegin && !st.live_start_blocked) {
      btnBegin.addEventListener("click", async () => {
        const nextSt = await apiPost("/api/session/start", { mode: activeMode });
        applyNewServerState(nextSt);
      });
    }
  }

  function renderRestBreakInterstitial(st) {
    const isBlockTransition = st.interstitial === "block_break";
    // At a block transition the finished block's total comes from the server (the same total the counter
    // showed for that block); mid-block, the items saved so far out of the current block's total.
    const prevBlockNumber = st.block_number - 1;
    const savedCount = isBlockTransition ? st.prev_block_total_items : st.item_number - 1;
    const savedTotal = isBlockTransition ? st.prev_block_total_items : st.block_total_items;

    // Recommended rest: a real 10-minute countdown (the previous card showed a fixed "08 : 42" that never moved).
    if (breakTimerId) clearInterval(breakTimerId);
    breakSecondsRemaining = BREAK_RECOMMENDED_SECONDS;

    root.innerHTML = `
      ${renderPilotBannerIfNeeded(st)}
      <header class="top-bar" role="banner">
        <div class="progress-cluster" aria-label="Session Progress">
          <span class="brand-title">blindpanel</span>
          <span class="badge mono">Item ${escapeHtml(savedCount)} / ${escapeHtml(savedTotal)}</span>
        </div>
        <div class="brand-group">
          <button type="button" class="btn btn-sm" data-action="toggle-theme">Light / Dark</button>
        </div>
      </header>

      <main class="content-single-card" role="main">
        <section class="panel-card" aria-labelledby="break-heading">
          <div style="display: flex; flex-direction: column; gap: 12px;">
            <div style="display: flex; align-items: center; justify-content: space-between;">
              <span class="badge badge-warn">Rest Break</span>
              <span class="mono" style="font-size: calc(12px * var(--ui-scale)); color: var(--text-secondary);">Item ${escapeHtml(savedCount)} / ${escapeHtml(savedTotal)} Saved</span>
            </div>

            <h1 tabindex="-1" id="break-heading">
              ${isBlockTransition ? `Block ${escapeHtml(prevBlockNumber)} Complete — Take a Break (Block ${escapeHtml(st.block_number)} Optional)` : "Mid-Block Rest Break — Take a Short Break"}
            </h1>

            <p style="color: var(--text-secondary); font-size: calc(13px * var(--ui-scale)); line-height: 1.48;">
              ${
                isBlockTransition
                  ? `All <strong>${escapeHtml(savedTotal)} items</strong> of Block ${escapeHtml(prevBlockNumber)} are complete and saved on disk. Take a short break to rest your eyes. <strong>Block ${escapeHtml(st.block_number)} (${escapeHtml(st.block_total_items)} side-by-side pairs) is optional</strong> — you may save and close now, or continue to Block ${escapeHtml(st.block_number)} after resting.`
                  : `Items 1–${escapeHtml(savedCount)} are saved on disk. Take a short break to rest your eyes before continuing with Item ${escapeHtml(st.item_number)} / ${escapeHtml(st.block_total_items)}.`
              }
            </p>

            <div style="background: var(--bg-elevated); border: 1.5px solid var(--border-strong); border-radius: 6px; padding: 12px 14px; display: flex; align-items: center; justify-content: space-between;">
              <div>
                <div style="font-size: calc(12px * var(--ui-scale)); font-weight: 700; text-transform: uppercase; color: var(--text-secondary);">
                  Recommended Rest Remaining
                </div>
                <div class="mono" id="break-timer-display" style="font-size: calc(28px * var(--ui-scale)); font-weight: 800; letter-spacing: 0.03em; margin: 2px 0;">
                  ${formatBreakClock(breakSecondsRemaining)}
                </div>
                <div style="font-size: calc(12px * var(--ui-scale)); color: var(--text-secondary);">
                  Look at a distant object ≥ 6 m away to rest your eyes.
                </div>
              </div>
              <span class="badge badge-pass">Progress Saved</span>
            </div>
          </div>

          <div style="display: flex; align-items: center; justify-content: space-between; border-top: 1px solid var(--border-subtle); padding-top: 10px; gap: 8px;">
            ${
              isBlockTransition
                ? `<button type="button" class="btn" id="btn-save-close">Save &amp; Close</button>
                   <button type="button" class="btn btn-primary" id="btn-resume-block2">Resume Block ${escapeHtml(st.block_number)} ↵</button>`
                : `<span></span>
                   <button type="button" class="btn btn-primary" id="btn-resume-break">Continue Session ↵</button>`
            }
          </div>
        </section>
      </main>
    `;
    updateThemeButtons();
    root.querySelectorAll("[data-action='toggle-theme']").forEach((b) => b.addEventListener("click", toggleTheme));

    breakTimerId = setInterval(() => {
      const disp = document.getElementById("break-timer-display");
      if (!disp) {
        clearInterval(breakTimerId);
        breakTimerId = null;
        return;
      }
      breakSecondsRemaining = Math.max(0, breakSecondsRemaining - 1);
      disp.textContent = formatBreakClock(breakSecondsRemaining);
      if (breakSecondsRemaining === 0) {
        clearInterval(breakTimerId);
        breakTimerId = null;
      }
    }, 1000);

    const btnResumeBreak = document.getElementById("btn-resume-break");
    if (btnResumeBreak) {
      btnResumeBreak.addEventListener("click", async () => {
        const nextSt = await apiPost("/api/session/resume_break", { mode: activeMode });
        applyNewServerState(nextSt);
      });
    }
    const btnResumeBlock2 = document.getElementById("btn-resume-block2");
    if (btnResumeBlock2) {
      btnResumeBlock2.addEventListener("click", async () => {
        const nextSt = await apiPost("/api/session/start_block2", { mode: activeMode });
        applyNewServerState(nextSt);
      });
    }
    const btnSaveClose = document.getElementById("btn-save-close");
    if (btnSaveClose) {
      btnSaveClose.addEventListener("click", async () => {
        const nextSt = await apiPost("/api/session/decline_block2", { mode: activeMode });
        applyNewServerState(nextSt);
      });
    }
  }

  function renderSessionCompleteInterstitial(st) {
    // Card tm (2): The rater export is removed entirely. The Session Complete view only thanks the rater and says the session is saved.
    // The counts are the server's list of fully rated blocks, each with the same total the session counter showed
    // for it ("Item N / 43" during Block 1 ends as "43 / 43"); a declined optional block is simply not listed.
    const doneBlocks = Array.isArray(st.completed_blocks) && st.completed_blocks.length > 0
      ? st.completed_blocks
      : [{ block_number: st.block_number, total_items: st.block_total_items }];
    const lastBlock = doneBlocks[doneBlocks.length - 1];
    const totalDone = lastBlock.total_items;
    const perBlockSummary = doneBlocks.map((b) => `Block ${b.block_number}: ${b.total_items} / ${b.total_items}`).join(" · ");
    const ratedHeading =
      doneBlocks.length === 1
        ? `${totalDone} / ${totalDone} items rated`
        : `${perBlockSummary} items rated`;
    const allSavedLine =
      doneBlocks.length === 1
        ? `All ${totalDone} items saved and verified`
        : `All items saved and verified (${perBlockSummary})`;
    root.innerHTML = `
      ${renderPilotBannerIfNeeded(st)}
      <header class="top-bar" role="banner">
        <div class="brand-group">
          <span class="brand-title">blindpanel</span>
          <span class="badge mono" id="counter-badge-complete">Item ${escapeHtml(totalDone)} / ${escapeHtml(totalDone)}</span>
          <span class="badge">Session Complete</span>
        </div>
        <div class="brand-group">
          <button type="button" class="btn btn-sm" data-action="toggle-theme">Light / Dark</button>
        </div>
      </header>

      <main class="content-single-card" role="main">
        <section class="panel-card" aria-labelledby="rater-complete-heading">
          <div style="display: flex; flex-direction: column; gap: 14px;">
            <div style="display: flex; align-items: center; justify-content: space-between;">
              <span class="badge badge-pass">Session Complete</span>
              <span class="mono" style="font-size: calc(12px * var(--ui-scale)); color: var(--text-secondary);">Item ${escapeHtml(totalDone)} / ${escapeHtml(totalDone)}</span>
            </div>

            <h1 tabindex="-1" id="rater-complete-heading">Session Complete — ${escapeHtml(ratedHeading)}</h1>

            <div class="progress-cluster">
              <div class="progress-track" style="width: 160px;" role="progressbar" aria-valuenow="100" aria-valuemin="0" aria-valuemax="100" aria-label="Item ${escapeHtml(totalDone)} of ${escapeHtml(totalDone)} complete">
                <div class="progress-fill" style="width: 100%;"></div>
              </div>
              <span style="font-size: calc(12.5px * var(--ui-scale)); font-weight: 700;">100% Complete (Item ${escapeHtml(totalDone)} / ${escapeHtml(totalDone)})</span>
            </div>

            <p id="session-saved-message" style="color: var(--text-secondary); font-size: calc(13.5px * var(--ui-scale)); line-height: 1.5;">
              Thank you for completing the evaluation. Your session is saved on disk; you may close this window safely.
            </p>
          </div>

          <div style="display: flex; align-items: center; justify-content: space-between; border-top: 1px solid var(--border-subtle); padding-top: 10px;">
            <span style="font-size: calc(12px * var(--ui-scale)); color: var(--text-secondary);">
              ${escapeHtml(allSavedLine)}
            </span>
          </div>
        </section>
      </main>
    `;
    updateThemeButtons();
    root.querySelectorAll("[data-action='toggle-theme']").forEach((b) => b.addEventListener("click", toggleTheme));
  }

  // ------------------------------------------------------------------
  // Active Rating Screen (Block 1 3-Clip BWS, Block 2 2AFC, BWS, Pairwise, MOS, ABX)
  // ------------------------------------------------------------------
  function renderActiveRatingStage(st) {
    const pct = Math.max(2, Math.round((st.item_number / st.block_total_items) * 100));
    const methodBadgeMap = {
      bws_3: "Pick Best & Worst",
      bws: "Pick Best & Worst",
      "2afc": "Side-by-Side Comparison",
      pairwise: "Pairwise Comparison",
      mos_likert: "Quality Rating (1–5)",
      abx: "ABX Reference Match",
    };
    const methodBadge = methodBadgeMap[st.method] || "Comparison";

    const is3Clip = st.k >= 3 && st.method !== "abx";
    const effLayout = is3Clip ? computeEffective3ClipLayout() : "2up";

    let gridClass = "video-grid-3";
    if (st.method === "2afc" || st.method === "pairwise" || st.k === 2) {
      gridClass = "video-grid-2-centered";
    } else if (is3Clip) {
      if (effLayout === "native") gridClass = "video-grid-native-3";
      else if (effLayout === "flip") gridClass = "video-grid-flip-single";
      else gridClass = "video-grid-3";
    }

    // Determine middle letter for bws_3 when both Best and Worst are picked
    let derivedMiddle = null;
    if (st.method === "bws_3" && draftBest && draftWorst && draftBest !== draftWorst) {
      const rem = st.letters.filter((l) => l !== draftBest && l !== draftWorst);
      if (rem.length === 1) derivedMiddle = rem[0];
    }

    // Build video tiles
    const clipsToRender =
      st.method === "abx"
        ? [
            { letter: "A", url: st.reference_clips.A },
            { letter: "B", url: st.reference_clips.B },
            { letter: "X", url: st.reference_clips.X },
          ]
        : st.clips;

    const tilesHtml = clipsToRender
      .map((clip) => {
        const letKey = clip.letter;
        let pickClass = "";
        let pickBadgeHtml = "";
        let ariaDesc = `Clip ${letKey}`;

        if (st.method === "bws_3" || st.method === "bws") {
          if (draftBest === letKey) {
            pickClass = "picked-best";
            pickBadgeHtml = `<div class="tile-pick-badge tile-pick-best">★ BEST</div>`;
            ariaDesc = `Clip ${letKey} — Selected as Best`;
          } else if (draftWorst === letKey) {
            pickClass = "picked-worst";
            pickBadgeHtml = `<div class="tile-pick-badge tile-pick-worst">✕ WORST</div>`;
            ariaDesc = `Clip ${letKey} — Selected as Worst`;
          } else if (derivedMiddle === letKey) {
            pickClass = "picked-middle";
            pickBadgeHtml = `<div class="tile-pick-badge tile-pick-middle">2nd (Auto)</div>`;
            ariaDesc = `Clip ${letKey} — Ranked 2nd Automatically`;
          }
        } else if (st.method === "2afc" || st.method === "pairwise" || st.method === "abx") {
          if (draftChoice === letKey) {
            pickClass = "picked-best";
            pickBadgeHtml = `<div class="tile-pick-badge tile-pick-best">★ SELECTED</div>`;
            ariaDesc = `Clip ${letKey} — Selected`;
          }
        }

        const flipHiddenClass =
          effLayout === "flip" && is3Clip && letKey !== activeFlipLetter ? "flip-inactive" : "";
        const effZoom = computeEffectiveZoom(effLayout);
        const zoomClass =
          effZoom === "1:1" ? "zoom-1to1" : effZoom === "2x" ? "zoom-2x" : "";

        return `
          <div class="video-tile ${pickClass} ${flipHiddenClass} ${zoomClass}" data-tile-letter="${escapeHtml(letKey)}" aria-hidden="${Boolean(flipHiddenClass)}" role="group" aria-label="${escapeHtml(ariaDesc)}">
            <video
              id="video-clip-${escapeHtml(letKey)}"
              data-clip-letter="${escapeHtml(letKey)}"
              src="${escapeHtml(clip.url)}"
              muted
              playsinline
              preload="auto"
            ></video>
            <div class="tile-letter-badge">${escapeHtml(letKey)}</div>
            ${pickBadgeHtml}
          </div>`;
      })
      .join("");

    // Layout & Flip Controls for 3-Clip detail visibility
    const flipSwitcherHtml = is3Clip
      ? `
        <div class="segmented-control" role="group" aria-label="View Layout Mode">
          <button type="button" class="seg-btn ${effLayout === "flip" ? "active" : ""}" data-layout-mode="flip" title="1:1 Single-Clip Flip Mode (keys 1 / 2 / 3)">1:1 Flip</button>
          <button type="button" class="seg-btn ${effLayout === "3up" || effLayout === "native" ? "active" : ""}" data-layout-mode="3up" title="3-Up Side-by-Side Grid">3-Up</button>
        </div>
        <div id="flip-controls" class="segmented-control ${effLayout === "flip" ? "" : "hidden"}" role="group" aria-label="Active Flip Clip">
                ${st.letters
                  .map(
                    (l, idx) =>
                      `<button type="button" class="seg-btn ${activeFlipLetter === l ? "active" : ""}" data-flip-letter="${escapeHtml(l)}" title="Show Clip ${escapeHtml(l)} (Key ${idx + 1})">${escapeHtml(l)} (${idx + 1})</button>`
                  )
                  .join("")}
        </div>
      `
      : "";

    // Question 2 Row (Manipulation M1-M4 items only)
    let q2Html = "";
    if (st.ask_q2 && st.question2) {
      const q2Locked = !firstPlayCompleted;
      const groupsHtml = st.letters
        .map((letKey) => {
          const curAns = draftQ2[letKey] || "";
          const btnsHtml = st.question2.options
            .map((opt) => {
              const isSel = curAns === opt.id;
              const selClass = isSel ? `selected-${escapeHtml(opt.id)}` : "";
              const prefix = isSel ? "✓ " : "";
              return `<button type="button" class="action-btn ${selClass}" aria-pressed="${isSel}" data-q2-letter="${escapeHtml(letKey)}" data-q2-val="${escapeHtml(opt.id)}" ${q2Locked ? "disabled" : ""}>${prefix}${escapeHtml(opt.label)}</button>`;
            })
            .join("");
          return `
            <div class="action-clip-group" role="group" aria-label="Clip ${escapeHtml(letKey)} Action Progress">
              <span class="action-clip-label">Clip ${escapeHtml(letKey)}:</span>
              ${btnsHtml}
            </div>`;
        })
        .join("");

      q2Html = `
        <div class="action-row" role="group" aria-label="Action Progress Question">
          <div class="action-row-header">
            <span class="action-question-title">${escapeHtml(st.question2.prompt)}</span>
            <span class="action-question-hint">${
              q2Locked ? "Unlocks after 1st full loop completes" : `Select one per clip (${escapeHtml(st.letters.join(", "))})`
            }</span>
          </div>
          <div class="action-grid-3">${groupsHtml}</div>
        </div>`;
    }

    // Decision Row (Method-driven)
    const effZoomForButtons = computeEffectiveZoom(effLayout);

    root.innerHTML = `
      ${renderPilotBannerIfNeeded(st)}
      <header class="top-bar" role="banner">
        <div class="progress-cluster" aria-label="Session Progress">
          <span class="brand-title">blindpanel</span>
          <span class="badge mono" id="counter-badge">${escapeHtml(st.counter_label)}</span>
          <div class="progress-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${escapeHtml(st.progress_aria_label)}">
            <div class="progress-fill" style="width: ${pct}%;"></div>
          </div>
          <span class="badge">${escapeHtml(methodBadge)}</span>
        </div>

        <div class="brand-group">
          ${st.can_undo ? `<button type="button" class="btn btn-sm" id="btn-undo" title="Undo previous item rating">↶ Undo</button>` : ""}
          <button type="button" class="btn btn-sm" id="btn-shortcuts" aria-haspopup="dialog" title="Keyboard shortcuts: 1-3 / A-C pick Best (or flip clip in 1:1 Flip mode), Shift+1-3 / Shift+A-C pick Worst, Y/P/N action progress, Space play/pause, Left/Right step frame, Enter submit, F flag flawed" aria-label="Keyboard Shortcuts">
            ? Shortcuts
          </button>
          <button type="button" class="btn btn-sm" data-action="toggle-theme">Light / Dark</button>
        </div>
      </header>

      <div class="prompt-strip" role="region" aria-label="Current Prompt and Visual Cue">
        <div class="prompt-main">
          <span class="prompt-id mono">${escapeHtml(st.prompt_id)}</span>
          <h1 tabindex="-1" class="prompt-text">${escapeHtml(st.prompt)}</h1>
        </div>
        <div class="prompt-moment" id="cue-strip">
          <strong>Look at:</strong> ${escapeHtml(st.rater_cue)}
        </div>
      </div>

      <main class="video-stage" role="main" aria-label="Video Comparison Stage">
        <div id="grey-gap-curtain" class="grey-gap-curtain hidden" aria-hidden="true"></div>
        <div id="video-grid-container" class="${escapeHtml(gridClass)}" data-effective-layout="${escapeHtml(effLayout)}">
          ${tilesHtml}
        </div>
      </main>

      <section class="bottom-hud" aria-label="Playback and Voting Controls">
        <div class="transport-row">
          <div class="transport-group">
            <button type="button" class="btn btn-sm" id="btn-play-pause">⏸ Pause</button>
            <button type="button" class="btn btn-sm" id="btn-restart" title="Restart from Frame 0">↺ Restart</button>
            <div class="segmented-control" role="group" aria-label="Frame Stepping">
              <button type="button" class="seg-btn" id="btn-step-back" title="Step back 1 frame">−1f</button>
              <span class="seg-btn mono" id="frame-readout" style="cursor: default; color: var(--text-primary);">Frame 1 / 61</span>
              <button type="button" class="seg-btn" id="btn-step-fwd" title="Step forward 1 frame">+1f</button>
            </div>
          </div>

          <div class="scrubber-box" aria-label="Synchronized Scrubber">
            <div class="scrubber-bar" id="scrubber-bar" role="slider" aria-label="Playback Timeline" aria-valuenow="1" aria-valuetext="Frame 1 of 61" aria-valuemin="1" aria-valuemax="61" tabindex="0">
              <div class="scrubber-fill" id="scrubber-fill" style="width: 0%;"></div>
            </div>
          </div>

          <div class="transport-group">
            ${flipSwitcherHtml}
            <div class="segmented-control" role="group" aria-label="Loop Mode">
              <button type="button" class="seg-btn ${loopMode === "loop" ? "active" : ""}" data-loop-mode="loop">Loop</button>
              <button type="button" class="seg-btn ${loopMode === "bounce" ? "active" : ""}" data-loop-mode="bounce">Bounce</button>
            </div>
            <div class="segmented-control" role="group" aria-label="Playback Speed">
              <button type="button" class="seg-btn ${playbackSpeed === 0.25 ? "active" : ""}" data-speed="0.25">0.25×</button>
              <button type="button" class="seg-btn ${playbackSpeed === 0.5 ? "active" : ""}" data-speed="0.5">0.5×</button>
              <button type="button" class="seg-btn ${playbackSpeed === 1.0 ? "active" : ""}" data-speed="1.0">1.0×</button>
            </div>
            <div class="segmented-control" role="group" aria-label="Viewport Zoom">
              <button type="button" class="seg-btn ${effZoomForButtons === "fit" ? "active" : ""}" data-zoom="fit">Fit</button>
              <button type="button" class="seg-btn ${effZoomForButtons === "1:1" ? "active" : ""}" data-zoom="1:1">1:1</button>
              <button type="button" class="seg-btn ${effZoomForButtons === "2x" ? "active" : ""}" data-zoom="2x">2×</button>
            </div>
          </div>
        </div>

        ${q2Html}

        <div class="decision-row">
          <span class="sr-only" id="vote-status" role="status" aria-atomic="true"></span>
          <div class="vote-cluster" id="vote-cluster"></div>

          <div class="notes-cluster">
            <input
              type="text"
              id="notes-input"
              class="notes-input"
              placeholder="Notes (optional)…"
              aria-label="Item notes"
            >
            <button type="button" class="btn btn-sm btn-flawed ${st.flawed ? "active-flawed" : ""}" id="btn-flag-flawed" aria-pressed="${Boolean(st.flawed)}" title="Flag this item if flawed or action cannot be shown (Key F)">
              ⚑ ${st.flawed ? "Flagged Flawed" : "Flag flawed item"}
            </button>
          </div>
        </div>
      </section>
    `;

    const voteClusterEl = document.getElementById("vote-cluster");
    if (voteClusterEl) {
      renderVoteClusterDom(voteClusterEl, st, derivedMiddle);
    }
    const notesEl = document.getElementById("notes-input");
    if (notesEl) {
      notesEl.value = draftNotes;
    }

    updateThemeButtons();
    root.querySelectorAll("button.seg-btn[data-layout-mode], button[data-flip-letter], button[data-zoom], button[data-speed], button[data-loop-mode]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.classList.contains("active")));
    });
    bindActiveStageEvents(st);
    setupSynchronizedVideos(st);
  }

  function appendTilePickBadge(tile, modClass, labelText) {
    const badge = document.createElement("div");
    badge.className = `tile-pick-badge ${modClass}`;
    badge.textContent = labelText;
    tile.appendChild(badge);
  }

  function renderVoteClusterDom(container, st, derivedMiddle) {
    const nodes = [];
    const active = document.activeElement;
    const offset = Array.from(container.querySelectorAll("button")).indexOf(active);
    function commit() {
      for (const group of nodes) {
        for (const button of group.querySelectorAll(".pick-btn")) {
          button.setAttribute("aria-pressed", String([...button.classList].some(c => c.startsWith("selected"))));
        }
      }
      container.replaceChildren(...nodes);
      const status = document.getElementById("vote-status");
      const order = container.querySelector("#order-summary-badge")?.textContent || "";
      const message = locked ? "Voting locked until one full play" : `Voting unlocked. ${order}`;
      if (status.textContent !== message) status.textContent = message;
      if (offset >= 0) {
        container.querySelectorAll("button")[offset]?.focus({ preventScroll: true });
      }
    }
    const locked = !firstPlayCompleted;
    if (locked) {
      const lockBadge = document.createElement("span");
      lockBadge.className = "badge badge-warn mono";
      lockBadge.id = "first-play-lock-badge";
      lockBadge.style.fontWeight = "800";
      lockBadge.style.padding = "4px 8px";
      lockBadge.textContent = "🔒 LOCKED UNTIL 1 FULL PLAY";
      nodes.push(lockBadge);
    }

    const q2Complete =
      !st.ask_q2 ||
      !st.question2 ||
      st.letters.every((l) => Boolean(draftQ2[l]));

    function makePickGroup(ariaLabel, labelText) {
      const group = document.createElement("div");
      group.className = "pick-group";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", ariaLabel);
      const lbl = document.createElement("span");
      lbl.className = "pick-label";
      lbl.textContent = labelText;
      group.appendChild(lbl);
      return group;
    }

    function makeSubmitBtn(labelText, enabled) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-primary";
      btn.id = "btn-submit-item";
      btn.disabled = !enabled;
      btn.textContent = labelText;
      btn.addEventListener("click", () => submitCurrentItem());
      return btn;
    }

    if (st.method === "bws_3" || st.method === "bws") {
      const targetLetters = st.method === "bws" ? st.remaining_letters : st.letters;
      const bestGroup = makePickGroup("Pick Best of 3", "Best:");
      targetLetters.forEach((l) => {
        const isSel = draftBest === l;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = isSel ? "pick-btn selected-best" : "pick-btn";
        btn.setAttribute("data-pick-role", "best");
        btn.setAttribute("data-pick-letter", l);
        btn.disabled = locked;
        btn.textContent = isSel ? `★ ${l}` : l;
        btn.addEventListener("click", () => {
          if (!firstPlayCompleted) return;
          draftBest = l;
          if (draftWorst === l) draftWorst = null;
          refreshSelectionAndLayoutInPlace();
        });
        bestGroup.appendChild(btn);
      });
      nodes.push(bestGroup);

      const worstGroup = makePickGroup("Pick Worst of 3", "Worst:");
      targetLetters.forEach((l) => {
        const isSel = draftWorst === l;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = isSel ? "pick-btn selected-worst" : "pick-btn";
        btn.setAttribute("data-pick-role", "worst");
        btn.setAttribute("data-pick-letter", l);
        btn.disabled = locked;
        btn.textContent = isSel ? `✕ ${l}` : l;
        btn.addEventListener("click", () => {
          if (!firstPlayCompleted) return;
          draftWorst = l;
          if (draftBest === l) draftBest = null;
          refreshSelectionAndLayoutInPlace();
        });
        worstGroup.appendChild(btn);
      });
      nodes.push(worstGroup);

      const orderBadge = document.createElement("span");
      orderBadge.className = "badge mono";
      orderBadge.id = "order-summary-badge";
      orderBadge.setAttribute("aria-label", "Complete Ranking Order");
      if (st.method === "bws_3" && draftBest && draftWorst && derivedMiddle) {
        orderBadge.textContent = `Order: ${draftBest} ≻ ${derivedMiddle} ≻ ${draftWorst}`;
      } else {
        orderBadge.textContent = "Pick Best & Worst";
      }
      nodes.push(orderBadge);

      const canSubmit = !locked && Boolean(draftBest && draftWorst && draftBest !== draftWorst && q2Complete);
      nodes.push(makeSubmitBtn("Submit & Next ↵", canSubmit));
      commit();
      return;
    }

    if (st.method === "2afc" || st.method === "pairwise") {
      const leftL = st.letters[0] || "A";
      const rightL = st.letters[1] || "B";
      const pairGroup = makePickGroup("Side-by-Side Selection", "Better overall quality:");

      function addChoiceButton(choiceVal, textWhenSelected, textDefault) {
        const isSel = draftChoice === choiceVal;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = isSel ? "pick-btn selected-best" : "pick-btn";
        btn.setAttribute("data-choice", choiceVal);
        btn.disabled = locked;
        btn.textContent = isSel ? textWhenSelected : textDefault;
        btn.addEventListener("click", () => {
          if (!firstPlayCompleted) return;
          draftChoice = choiceVal;
          refreshSelectionAndLayoutInPlace();
        });
        pairGroup.appendChild(btn);
      }

      addChoiceButton(leftL, `★ Prefer Left (${leftL})`, `Prefer Left (${leftL})`);
      addChoiceButton(rightL, `★ Prefer Right (${rightL})`, `Prefer Right (${rightL})`);
      if (st.method === "pairwise" && st.allow_unsure) {
        addChoiceButton("unsure", "★ Unsure", "Unsure");
      }
      nodes.push(pairGroup);

      const canSubmit = !locked && Boolean(draftChoice) && q2Complete;
      nodes.push(makeSubmitBtn("Submit Pair ↵", canSubmit));
      commit();
      return;
    }

    if (st.method === "abx") {
      const abxGroup = makePickGroup("ABX Selection", "Clip X matches:");
      ["A", "B"].forEach((refLet) => {
        const isSel = draftChoice === refLet;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = isSel ? "pick-btn selected-best" : "pick-btn";
        btn.setAttribute("data-choice", refLet);
        btn.disabled = locked;
        btn.textContent = isSel ? `★ Reference ${refLet}` : `Reference ${refLet}`;
        btn.addEventListener("click", () => {
          if (!firstPlayCompleted) return;
          draftChoice = refLet;
          refreshSelectionAndLayoutInPlace();
        });
        abxGroup.appendChild(btn);
      });
      nodes.push(abxGroup);

      const canSubmit = !locked && (draftChoice === "A" || draftChoice === "B") && q2Complete;
      nodes.push(makeSubmitBtn("Submit ABX ↵", canSubmit));
      commit();
      return;
    }

    if (st.method === "mos_likert") {
      const scale = st.likert_scale || [
        { score: 5, label: "5" },
        { score: 4, label: "4" },
        { score: 3, label: "3" },
        { score: 2, label: "2" },
        { score: 1, label: "1" },
      ];
      st.letters.forEach((letKey) => {
        const curScore = draftLikert[letKey];
        const mosGroup = makePickGroup(`MOS Score Clip ${letKey}`, `Clip ${letKey}:`);
        scale.forEach((pt) => {
          const numScore = Number(pt.score);
          const isSel = Number(curScore) === numScore;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = isSel ? "pick-btn selected-best" : "pick-btn";
          btn.setAttribute("data-likert-letter", letKey);
          btn.setAttribute("data-likert-score", String(pt.score));
          btn.disabled = locked;
          btn.textContent = String(pt.score);
          btn.addEventListener("click", () => {
            if (!firstPlayCompleted) return;
            draftLikert[letKey] = numScore;
            refreshSelectionAndLayoutInPlace();
          });
          mosGroup.appendChild(btn);
        });
        nodes.push(mosGroup);
      });

      const allScored = st.letters.every((l) => draftLikert[l] != null);
      const canSubmit = !locked && allScored && q2Complete;
      nodes.push(makeSubmitBtn("Submit Rating ↵", canSubmit));
      commit();
      return;
    }

    container.replaceChildren();
  }

  // Update selection UI in-place without recreating <video> elements (preserves exact playback frame!)
  function setActive(button, selected) {
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  }

  function refreshSelectionAndLayoutInPlace() {
    const st = serverState;
    if (!st) return;

    const is3Clip = st.k >= 3 && st.method !== "abx";
    const effLayout = is3Clip ? computeEffective3ClipLayout() : "2up";
    const gridEl = document.getElementById("video-grid-container");
    if (gridEl && is3Clip) {
      gridEl.className =
        effLayout === "native"
          ? "video-grid-native-3"
          : effLayout === "flip"
          ? "video-grid-flip-single"
          : "video-grid-3";
      gridEl.setAttribute("data-effective-layout", effLayout);
    }
    const effZoom = computeEffectiveZoom(effLayout);

    let derivedMiddle = null;
    if (st.method === "bws_3" && draftBest && draftWorst && draftBest !== draftWorst) {
      const rem = st.letters.filter((l) => l !== draftBest && l !== draftWorst);
      if (rem.length === 1) derivedMiddle = rem[0];
    }

    // Update each video tile's classes and badge without touching the <video> element
    const tiles = document.querySelectorAll(".video-tile[data-tile-letter]");
    tiles.forEach((tile) => {
      const letKey = tile.getAttribute("data-tile-letter");
      tile.classList.remove(
        "picked-best",
        "picked-worst",
        "picked-middle",
        "flip-inactive",
        "zoom-1to1",
        "zoom-2x"
      );
      if (effLayout === "flip" && is3Clip && letKey !== activeFlipLetter) {
        tile.classList.add("flip-inactive");
      }
      tile.setAttribute("aria-hidden", String(tile.classList.contains("flip-inactive")));
      if (effZoom === "1:1") tile.classList.add("zoom-1to1");
      if (effZoom === "2x") tile.classList.add("zoom-2x");

      const oldBadge = tile.querySelector(".tile-pick-badge");
      if (oldBadge) oldBadge.remove();

      if (st.method === "bws_3" || st.method === "bws") {
        if (draftBest === letKey) {
          tile.classList.add("picked-best");
          tile.setAttribute("aria-label", `Clip ${letKey} — Selected as Best`);
          appendTilePickBadge(tile, "tile-pick-best", "★ BEST");
        } else if (draftWorst === letKey) {
          tile.classList.add("picked-worst");
          tile.setAttribute("aria-label", `Clip ${letKey} — Selected as Worst`);
          appendTilePickBadge(tile, "tile-pick-worst", "✕ WORST");
        } else if (derivedMiddle === letKey) {
          tile.classList.add("picked-middle");
          tile.setAttribute("aria-label", `Clip ${letKey} — Ranked 2nd Automatically`);
          appendTilePickBadge(tile, "tile-pick-middle", "2nd (Auto)");
        } else {
          tile.setAttribute("aria-label", `Clip ${letKey}`);
        }
      } else if (draftChoice === letKey) {
        tile.classList.add("picked-best");
        tile.setAttribute("aria-label", `Clip ${letKey} — Selected`);
        appendTilePickBadge(tile, "tile-pick-best", "★ SELECTED");
      }
    });

    // Update Q2 buttons in place
    if (st.ask_q2 && st.question2) {
      const q2Locked = !firstPlayCompleted;
      const hintEl = document.querySelector(".action-question-hint");
      if (hintEl) {
        hintEl.textContent = q2Locked
          ? "Unlocks after 1st full loop completes"
          : `Select one per clip (${st.letters.join(", ")})`;
      }
      document.querySelectorAll("[data-q2-letter]").forEach((btn) => {
        const l = matchAllowedLetter(st, btn.getAttribute("data-q2-letter"));
        const rawVal = btn.getAttribute("data-q2-val");
        const opt = st.question2.options.find((o) => o.id === rawVal);
        const isSel = Boolean(l && opt && draftQ2[l] === opt.id);
        btn.disabled = q2Locked;
        btn.setAttribute("aria-pressed", String(isSel));
        btn.className = isSel && opt ? `action-btn selected-${opt.id}` : "action-btn";
        btn.textContent = `${isSel ? "✓ " : ""}${opt ? opt.label : ""}`;
      });
    }

    // Re-render vote cluster using safe DOM node construction
    const voteCluster = document.getElementById("vote-cluster");
    if (voteCluster) {
      renderVoteClusterDom(voteCluster, st, derivedMiddle);
    }

    // Keep the toolbar and videos mounted. A resize can hide the focused flip button.
    const flips = document.getElementById("flip-controls");
    if (flips) {
      if (effLayout !== "flip" && flips.contains(document.activeElement)) {
        root.querySelector('[data-layout-mode="3up"]').focus();
      }
      flips.classList.toggle("hidden", effLayout !== "flip");
    }
    document.querySelectorAll("[data-layout-mode]").forEach((btn) => {
      const m = btn.getAttribute("data-layout-mode");
      setActive(btn, (m === "flip" && effLayout === "flip") || (m === "3up" && effLayout !== "flip"));
    });
    document.querySelectorAll("[data-flip-letter]").forEach((btn) => {
      setActive(btn, btn.getAttribute("data-flip-letter") === activeFlipLetter);
    });
    document.querySelectorAll("[data-zoom]").forEach((btn) => {
      setActive(btn, btn.getAttribute("data-zoom") === effZoom);
    });
  }

  let shortcutsEnabled = true;
  function bindActiveStageEvents(st) {
    const help = document.getElementById("btn-shortcuts");
    help.addEventListener("click", () => {
      const dialog = document.createElement("dialog");
      dialog.className = "shortcuts-dialog";
      dialog.setAttribute("aria-label", "Keyboard shortcuts");
      const text = document.createElement("p");
      text.className = "shortcuts-dialog-text";
      text.textContent = help.title;
      const toggle = document.createElement("input");
      toggle.type = "checkbox";
      toggle.className = "shortcuts-toggle-input";
      toggle.checked = shortcutsEnabled;
      toggle.addEventListener("change", () => { shortcutsEnabled = toggle.checked; });
      const label = document.createElement("label");
      label.className = "shortcuts-toggle-label";
      label.append(toggle, " Enable keyboard shortcuts for this session");
      const close = document.createElement("button");
      close.type = "button";
      close.className = "btn btn-sm shortcuts-close-btn";
      close.textContent = "Close";
      close.addEventListener("click", () => dialog.close());
      const actions = document.createElement("div");
      actions.className = "shortcuts-dialog-actions";
      actions.append(label, close);
      dialog.addEventListener("close", () => { dialog.remove(); help.focus(); });
      dialog.append(text, actions);
      document.body.append(dialog);
      dialog.showModal();
    });
    root.querySelectorAll("[data-action='toggle-theme']").forEach((b) => b.addEventListener("click", toggleTheme));

    document.querySelectorAll("[data-q2-letter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!firstPlayCompleted || !st.question2) return;
        const l = matchAllowedLetter(st, btn.getAttribute("data-q2-letter"));
        const rawVal = btn.getAttribute("data-q2-val");
        const opt = st.question2.options.find((o) => o.id === rawVal);
        if (!l || !opt) return;
        draftQ2[l] = opt.id;
        refreshSelectionAndLayoutInPlace();
      });
    });

    document.querySelectorAll("[data-layout-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        manualLayoutOverride = normalizeLayoutOverride(btn.getAttribute("data-layout-mode"));
        refreshSelectionAndLayoutInPlace();
      });
    });

    document.querySelectorAll("[data-flip-letter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const matched = matchAllowedLetter(st, btn.getAttribute("data-flip-letter"));
        if (matched) activeFlipLetter = matched;
        refreshSelectionAndLayoutInPlace();
      });
    });

    document.querySelectorAll("[data-zoom]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeZoom = normalizeZoomSetting(btn.getAttribute("data-zoom"));
        refreshSelectionAndLayoutInPlace();
      });
    });

    document.querySelectorAll("[data-speed]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const parsed = parseFloat(btn.getAttribute("data-speed"));
        playbackSpeed = parsed === 0.25 ? 0.25 : parsed === 0.5 ? 0.5 : 1.0;
        Object.values(videoElements).forEach((v) => {
          v.playbackRate = playbackSpeed;
        });
        document.querySelectorAll("[data-speed]").forEach((b) => {
          setActive(b, parseFloat(b.getAttribute("data-speed")) === playbackSpeed);
        });
      });
    });

    document.querySelectorAll("[data-loop-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        loopMode = btn.getAttribute("data-loop-mode") === "bounce" ? "bounce" : "loop";
        document.querySelectorAll("[data-loop-mode]").forEach((b) => {
          setActive(b, b.getAttribute("data-loop-mode") === loopMode);
        });
      });
    });

    const notesInp = document.getElementById("notes-input");
    if (notesInp) {
      notesInp.addEventListener("input", () => {
        draftNotes = notesInp.value;
      });
    }

    const btnFlag = document.getElementById("btn-flag-flawed");
    if (btnFlag) {
      btnFlag.addEventListener("click", async () => {
        const nextSt = await apiPost("/api/flag_flawed", {
          mode: activeMode,
          global_index: st.global_index,
          flawed: !st.flawed,
          reason: draftNotes || "Flagged by rater",
        });
        serverState.flawed = nextSt.flawed;
        btnFlag.setAttribute("aria-pressed", String(nextSt.flawed));
        btnFlag.classList.toggle("active-flawed", nextSt.flawed);
        btnFlag.textContent = `⚑ ${nextSt.flawed ? "Flagged Flawed" : "Flag flawed item"}`;
      });
    }

    const btnUndo = document.getElementById("btn-undo");
    if (btnUndo) {
      btnUndo.addEventListener("click", async () => {
        const nextSt = await apiPost("/api/undo", { mode: activeMode });
        applyNewServerState(nextSt);
      });
    }
  }

  function setupSynchronizedVideos(st) {
    if (syncInterval) clearInterval(syncInterval);
    videoElements = {};
    const vids = Array.from(document.querySelectorAll("video[data-clip-letter]"));
    if (vids.length === 0) return;

    vids.forEach((v) => {
      const letKey = v.getAttribute("data-clip-letter");
      videoElements[letKey] = v;
      v.playbackRate = playbackSpeed;
    });

    const lead = vids[0];
    const playPauseBtn = document.getElementById("btn-play-pause");
    const restartBtn = document.getElementById("btn-restart");
    const stepBackBtn = document.getElementById("btn-step-back");
    const stepFwdBtn = document.getElementById("btn-step-fwd");
    const scrubberBar = document.getElementById("scrubber-bar");
    const scrubberFill = document.getElementById("scrubber-fill");
    const frameReadout = document.getElementById("frame-readout");

    let bounceDirection = 1; // 1 = forward, -1 = reverse (used when loopMode === "bounce")

    function syncFollowersToLead() {
      const t = lead.currentTime || 0;
      for (let i = 1; i < vids.length; i++) {
        if (Math.abs((vids[i].currentTime || 0) - t) > 0.04) {
          try {
            vids[i].currentTime = t;
          } catch (_) {}
        }
      }
    }

    function handleEndOfClip() {
      if (!firstPlayCompleted) {
        firstPlayCompleted = true;
        refreshSelectionAndLayoutInPlace();
      }
      if (loopMode === "bounce") {
        bounceDirection = -1;
        vids.forEach((v) => {
          try {
            v.pause();
          } catch (_) {}
        });
        return;
      }
      bounceDirection = 1;
      vids.forEach((v) => {
        try {
          v.currentTime = 0;
          v.play().catch(() => {});
        } catch (_) {}
      });
    }

    function updateScrubberAndUnlock() {
      const dur = lead.duration && isFinite(lead.duration) ? lead.duration : 2.54;
      const cur = lead.currentTime || 0;
      if (cur > maxWatchedTime) maxWatchedTime = cur;

      const totalFrames = 61;
      const frameNum = Math.min(totalFrames, Math.max(1, Math.round((cur / dur) * totalFrames) + 1));
      if (frameReadout) frameReadout.textContent = `Frame ${frameNum} / ${totalFrames}`;
      if (scrubberFill) scrubberFill.style.width = `${Math.min(100, (cur / dur) * 100).toFixed(1)}%`;
      if (scrubberBar) {
        scrubberBar.setAttribute("aria-valuenow", String(frameNum));
        scrubberBar.setAttribute("aria-valuetext", `Frame ${frameNum} of ${totalFrames}`);
      }

      if (!firstPlayCompleted && (cur >= dur - 0.12 || maxWatchedTime >= dur - 0.12)) {
        firstPlayCompleted = true;
        refreshSelectionAndLayoutInPlace();
      }

      if (cur >= dur - 0.04 && isPlaying && bounceDirection === 1 && !lead.paused) {
        handleEndOfClip();
      }
    }

    lead.addEventListener("ended", () => {
      if (isPlaying) {
        handleEndOfClip();
      } else if (!firstPlayCompleted) {
        firstPlayCompleted = true;
        refreshSelectionAndLayoutInPlace();
      }
    });

    lead.addEventListener("timeupdate", () => {
      syncFollowersToLead();
      updateScrubberAndUnlock();
    });

    syncInterval = setInterval(() => {
      if (!lead || !isPlaying) return;
      if (loopMode === "bounce" && bounceDirection === -1) {
        const stepSec = 0.08 * playbackSpeed;
        const nextT = Math.max(0, (lead.currentTime || 0) - stepSec);
        vids.forEach((v) => {
          try {
            v.currentTime = nextT;
          } catch (_) {}
        });
        updateScrubberAndUnlock();
        if (nextT <= 0.02) {
          bounceDirection = 1;
          vids.forEach((v) => {
            try {
              v.currentTime = 0;
              v.play().catch(() => {});
            } catch (_) {}
          });
        }
        return;
      }
      if (loopMode !== "bounce" && bounceDirection === -1) {
        bounceDirection = 1;
        vids.forEach((v) => v.play().catch(() => {}));
      }
      if (!lead.paused) {
        syncFollowersToLead();
        updateScrubberAndUnlock();
      }
    }, 80);

    // Start all clips in lockstep once ready
    Promise.all(
      vids.map(
        (v) =>
          new Promise((resolve) => {
            if (v.readyState >= 2) resolve();
            else {
              v.addEventListener("canplay", () => resolve(), { once: true });
              setTimeout(resolve, 600);
            }
          })
      )
    ).then(() => {
      const seekParam = params.get("t");
      if (seekParam != null) {
        const targetT = parseFloat(seekParam);
        vids.forEach((v) => {
          try {
            v.currentTime = targetT;
          } catch (_) {}
        });
        isPlaying = false;
        if (playPauseBtn) playPauseBtn.textContent = "▶ Play";
        updateScrubberAndUnlock();
      } else {
        isPlaying = true;
        vids.forEach((v) => v.play().catch(() => {}));
      }
    });

    if (playPauseBtn) {
      playPauseBtn.addEventListener("click", () => {
        if (!isPlaying) {
          isPlaying = true;
          if (bounceDirection === 1) {
            vids.forEach((v) => v.play().catch(() => {}));
          }
          playPauseBtn.textContent = "⏸ Pause";
        } else {
          isPlaying = false;
          vids.forEach((v) => v.pause());
          syncFollowersToLead();
          playPauseBtn.textContent = "▶ Play";
        }
      });
    }

    if (restartBtn) {
      restartBtn.addEventListener("click", () => {
        bounceDirection = 1;
        vids.forEach((v) => {
          try {
            v.currentTime = 0;
          } catch (_) {}
        });
        updateScrubberAndUnlock();
      });
    }

    function stepFrames(deltaFrames) {
      isPlaying = false;
      bounceDirection = 1;
      vids.forEach((v) => v.pause());
      if (playPauseBtn) playPauseBtn.textContent = "▶ Play";
      const dur = lead.duration && isFinite(lead.duration) ? lead.duration : 2.54;
      const nextT = Math.max(0, Math.min(dur, (lead.currentTime || 0) + deltaFrames * (1 / 24)));
      vids.forEach((v) => {
        try {
          v.currentTime = nextT;
        } catch (_) {}
      });
      if (nextT >= dur - 0.12 && !firstPlayCompleted) {
        firstPlayCompleted = true;
        refreshSelectionAndLayoutInPlace();
      }
      updateScrubberAndUnlock();
    }

    if (stepBackBtn) stepBackBtn.addEventListener("click", () => stepFrames(-1));
    if (stepFwdBtn) stepFwdBtn.addEventListener("click", () => stepFrames(1));

    if (scrubberBar) {
      scrubberBar.addEventListener("keydown", (ev) => {
        if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
        const steps = {
          ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1,
          PageDown: -10, PageUp: 10, Home: -Infinity, End: Infinity,
        };
        if (!Object.hasOwn(steps, ev.key)) return;
        ev.preventDefault();
        stepFrames(steps[ev.key]);
      });
      scrubberBar.addEventListener("click", (ev) => {
        const rect = scrubberBar.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        const dur = lead.duration && isFinite(lead.duration) ? lead.duration : 2.54;
        const targetT = ratio * dur;
        vids.forEach((v) => {
          try {
            v.currentTime = targetT;
          } catch (_) {}
        });
        if (ratio >= 0.95 && !firstPlayCompleted) {
          firstPlayCompleted = true;
          refreshSelectionAndLayoutInPlace();
        }
        updateScrubberAndUnlock();
      });
    }
  }

  async function submitCurrentItem() {
    const st = serverState;
    if (!st || !firstPlayCompleted) return;
    const payload = {
      mode: activeMode,
      global_index: st.global_index,
      best_letter: draftBest,
      worst_letter: draftWorst,
      choice: draftChoice,
      q2_by_letter: draftQ2,
      likert_by_letter: draftLikert,
      notes: draftNotes,
      flawed: st.flawed,
    };

    try {
      const nextSt = await apiPost("/api/submit", payload);
      // Show 700 ms #808080 grey adaptation curtain between trials (DESIGN-cosmos3-quant-human-test-2026-10-30.md:247)
      const curtain = document.getElementById("grey-gap-curtain");
      if (curtain && nextSt.global_index !== st.global_index && !nextSt.interstitial) {
        curtain.classList.remove("hidden");
        await new Promise((r) => setTimeout(r, INTER_TRIAL_CURTAIN_MS));
      }
      applyNewServerState(nextSt);
    } catch (err) {
      alert(err.message);
    }
  }

  // Responsive layout switch on window resize without losing video time or draft selections
  window.addEventListener("resize", () => {
    if (!serverState || serverState.interstitial) return;
    const is3Clip = serverState.k >= 3 && serverState.method !== "abx";
    if (!is3Clip) return;
    const gridEl = document.getElementById("video-grid-container");
    const prevLayout = gridEl ? gridEl.getAttribute("data-effective-layout") : null;
    const nextLayout = computeEffective3ClipLayout();
    if (prevLayout !== nextLayout) {
      refreshSelectionAndLayoutInPlace();
    }
  });

  // Global keyboard shortcuts (Card tm item 5: Y/P/N for Q2, Shift+1-3 for Worst in 3-up, F for flag flawed)
  window.addEventListener("keydown", (ev) => {
    if (!shortcutsEnabled || ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.target instanceof Element) {
      if (ev.target.closest("dialog, input, textarea, select, [contenteditable]")) return;
      if ([" ", "Enter"].includes(ev.key) && ev.target.closest("button, a, [role=button]")) return;
    }
    if (!serverState || serverState.interstitial) {
      if (ev.key === "Enter" && serverState) {
        const beginBtn = document.getElementById("btn-begin-session");
        if (beginBtn && !beginBtn.disabled) beginBtn.click();
      }
      return;
    }
    if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "TEXTAREA")) return;

    const st = serverState;
    const is3Clip = st.k >= 3 && st.method !== "abx";
    const effLayout = is3Clip ? computeEffective3ClipLayout() : "2up";

    // Shift+1 / Shift+2 / Shift+3 pick Worst in 3-Up mode (Card tm item 5)
    if (ev.shiftKey && (ev.key in SHIFT_DIGIT_MAP || ev.code in SHIFT_DIGIT_MAP)) {
      const idx = ev.key in SHIFT_DIGIT_MAP ? SHIFT_DIGIT_MAP[ev.key] : SHIFT_DIGIT_MAP[ev.code];
      const letKey = st.letters[idx];
      if (!letKey || !firstPlayCompleted) return;
      if (st.method === "bws_3" || st.method === "bws") {
        ev.preventDefault();
        draftWorst = letKey;
        if (draftBest === letKey) draftBest = null;
        refreshSelectionAndLayoutInPlace();
      }
      return;
    }

    // Keys 1 / 2 / 3 flip active clip in 1:1 Flip mode (or pick Best/Choice in 2-up / 3-up)
    if (["1", "2", "3"].includes(ev.key) && !ev.shiftKey) {
      const idx = parseInt(ev.key, 10) - 1;
      const letKey = st.letters[idx];
      if (!letKey) return;
      if (is3Clip && effLayout === "flip") {
        ev.preventDefault();
        activeFlipLetter = letKey;
        refreshSelectionAndLayoutInPlace();
        return;
      }
      if (firstPlayCompleted) {
        ev.preventDefault();
        if (st.method === "bws_3" || st.method === "bws") {
          draftBest = letKey;
          if (draftWorst === letKey) draftWorst = null;
        } else if (st.method === "2afc" || st.method === "pairwise" || st.method === "abx") {
          draftChoice = letKey;
        }
        refreshSelectionAndLayoutInPlace();
      }
      return;
    }

    const upper = ev.key.toUpperCase();

    // Keys A / B / C pick Best (or Shift+A/B/C pick Worst)
    if (st.letters.includes(upper) && firstPlayCompleted) {
      ev.preventDefault();
      if (st.method === "bws_3" || st.method === "bws") {
        if (ev.shiftKey) {
          draftWorst = upper;
          if (draftBest === upper) draftBest = null;
        } else {
          draftBest = upper;
          if (draftWorst === upper) draftWorst = null;
        }
      } else if (st.method === "2afc" || st.method === "pairwise" || st.method === "abx") {
        draftChoice = upper;
      }
      refreshSelectionAndLayoutInPlace();
      return;
    }

    // Keys Y / P / N answer Question 2 (Action Completion: Yes / Partly / No) for the active or next unanswered clip
    const q2ShortcutMap = { "Y": "yes", "P": "partly", "N": "no" };
    if (upper in q2ShortcutMap && st.ask_q2 && st.question2 && firstPlayCompleted) {
      ev.preventDefault();
      const q2Val = q2ShortcutMap[upper];
      let targetLetter = null;
      if (effLayout === "flip" && st.letters.includes(activeFlipLetter)) {
        targetLetter = activeFlipLetter;
      } else {
        targetLetter = st.letters.find((l) => !draftQ2[l]) || st.letters[0];
      }
      if (targetLetter) {
        draftQ2[targetLetter] = q2Val;
        refreshSelectionAndLayoutInPlace();
      }
      return;
    }

    // Key F toggles Flag Flawed item
    if (upper === "F" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      const flagBtn = document.getElementById("btn-flag-flawed");
      if (flagBtn) flagBtn.click();
      return;
    }

    if (ev.key === " ") {
      ev.preventDefault();
      const pp = document.getElementById("btn-play-pause");
      if (pp) pp.click();
    } else if (ev.key === "ArrowLeft") {
      ev.preventDefault();
      const sb = document.getElementById("btn-step-back");
      if (sb) sb.click();
    } else if (ev.key === "ArrowRight") {
      ev.preventDefault();
      const sf = document.getElementById("btn-step-fwd");
      if (sf) sf.click();
    } else if (ev.key === "Enter") {
      const sub = document.getElementById("btn-submit-item");
      if (sub && !sub.disabled) {
        ev.preventDefault();
        sub.click();
      }
    }
  });

  // __BLINDPANEL_TEST_HOOKS_SLOT__

  loadViewData().catch((err) => {
    const errDiv = document.createElement("div");
    errDiv.style.padding = "20px";
    errDiv.setAttribute("role", "alert");
    errDiv.style.color = "var(--status-flag-text)";
    errDiv.style.background = "var(--status-flag-bg)";
    errDiv.textContent = `Failed to load session: ${err && err.message ? err.message : String(err)}`;
    root.replaceChildren(errDiv);
  });
})();
