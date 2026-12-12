import { Pm5Controller, RowingMath, initialTelemetry } from './ble.js';
import {
  analyzeWorkout,
  buildAnalytics,
  buildIcsDownload,
  classifyHrZone,
  defaultProfile,
  evaluateAdaptivePace,
  extendWorkout,
  generateTwelveWeekPlan,
  parseTimeToSeconds,
  recommendNextWorkout,
  speakCoach
} from './coach.js';

const STORAGE_KEY = 'ergcoach_pwa_state_v1';

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.profile && Array.isArray(parsed.workouts) && Array.isArray(parsed.plan)) {
        return parsed;
      }
    }
  } catch (_) {}
  const profile = defaultProfile();
  return {
    profile,
    workouts: [],
    weights: [{ id: 'w_init', timestamp: Date.now(), weightKg: 96.0, note: 'Starting baseline' }],
    plan: generateTwelveWeekPlan(profile, null)
  };
}

let state = loadState();
let currentTab = 'coach';
let telemetry = initialTelemetry();
let activeWorkout = null;
let liveCue = null;
let lastBlockIdx = -1;
let lastMilestone = 0;
let workoutCompletedAnnounced = false;
let activeModal = null; // { type, payload }

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function showToast(msg) {
  const root = document.getElementById('toast-root');
  root.innerHTML = `<div class="toast">${escapeHtml(msg)}</div>`;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { root.innerHTML = ''; }, 3200);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const pm5 = new Pm5Controller((tel) => {
  telemetry = tel;
  evaluateLiveCue();
  if (currentTab === 'live' || activeModal?.type === 'setup') {
    render();
  }
});

function evaluateLiveCue() {
  if (!telemetry.isRowing || telemetry.elapsedSeconds < 4) return;
  const workout = activeWorkout || recommendNextWorkout(state.workouts, state.plan, state.profile).workout;
  const blocks = workout?.blocks || [];
  const totalSec = blocks.reduce((s, b) => s + b.durationSeconds, 0);

  if (totalSec >= 60 && !workoutCompletedAnnounced && telemetry.elapsedSeconds >= totalSec) {
    workoutCompletedAnnounced = true;
    liveCue = {
      headline: 'WORKOUT COMPLETE!',
      detail: 'Target time reached! Tap Finish & Save Row below, or tap +5 min if you want to keep going.',
      tone: 'amber'
    };
    speakCoach('Workout complete! Great job. Tap Finish and Save, or add five minutes if you want to keep rowing.', state.profile.voiceCoachEnabled, true);
    return;
  }

  let acc = 0, idx = 0;
  for (let i = 0; i < blocks.length; i++) {
    acc += blocks[i].durationSeconds;
    if (telemetry.elapsedSeconds < acc) { idx = i; break; }
    idx = i;
  }
  const block = blocks[idx];
  if (block && idx !== lastBlockIdx) {
    lastBlockIdx = idx;
    liveCue = { headline: block.name, detail: `${block.coachCue} Target ${block.targetSpmMin}–${block.targetSpmMax} spm.`, tone: 'teal' };
    speakCoach(`${liveCue.headline}. ${liveCue.detail}`, state.profile.voiceCoachEnabled);
    return;
  }
  const milestone = Math.floor(telemetry.distanceMeters / 500) * 500;
  if (milestone >= 500 && milestone > lastMilestone) {
    lastMilestone = milestone;
    liveCue = { headline: `${milestone}m Milestone`, detail: 'Smooth, controlled strokes — rhythm looks strong.', tone: 'amber' };
    speakCoach(`${milestone} meters complete. Nice steady rhythm.`, state.profile.voiceCoachEnabled);
  }
}

function renderProfileBars(blocks, elapsedSec = null) {
  if (!blocks || !blocks.length) return '';
  const total = Math.max(1, blocks.reduce((s, b) => s + b.durationSeconds, 0));
  const bars = blocks.map((b) => {
    const pct = Math.max(3, (b.durationSeconds / total) * 100);
    const nm = (b.name || '').toLowerCase();
    let h = 68, col = 'var(--teal)';
    if (nm.includes('rest') || nm.includes('reset')) { h = 26; col = '#475569'; }
    else if (nm.includes('warm') || nm.includes('cool')) { h = 42; col = 'var(--sky)'; }
    else if (b.targetSpmMax >= 23 || nm.includes('rep')) { h = 92; col = 'var(--amber)'; }
    return `<div class="profile-bar" style="width:${pct}%;height:${h}%;background:${col}"></div>`;
  }).join('');
  const playhead = elapsedSec !== null
    ? `<div class="playhead" style="left:${Math.min(98.5, Math.max(1, (elapsedSec / total) * 100))}%"></div>`
    : '';
  return `
    <div class="profile-bars">${bars}${playhead}</div>
    <div class="row-between muted" style="font-size:10px;margin-top:4px">
      <span>0m</span><span>Blue: Warm/Cool • Teal: Zone 2 • Amber: Intervals</span><span>${Math.round(total / 60)}m</span>
    </div>`;
}

function workoutsThisWeek() {
  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  monday.setHours(0, 0, 0, 0);
  return state.workouts.filter((w) => w.timestamp >= monday.getTime()).length;
}

function renderCoachTab() {
  const rec = recommendNextWorkout(state.workouts, state.plan, state.profile);
  const w = rec.workout;
  const weeklyDone = workoutsThisWeek();
  const weeklyGoal = state.profile.targetWorkoutsPerWeek || 3;
  const totalMeters = state.workouts.reduce((s, x) => s + (x.distanceMeters || 0), 0);
  const totalKcal = state.workouts.reduce((s, x) => s + (x.calories || 0), 0);
  const latest = state.workouts[0];
  const pct = Math.min(100, Math.round((weeklyDone / weeklyGoal) * 100));

  return `
    <div class="stack">
      <div class="title-lg">Welcome back, ${escapeHtml(state.profile.name)}</div>

      <div class="grid-4">
        <div class="stat-tile"><div class="kicker muted">Weekly</div><div class="val teal">${weeklyDone}/${weeklyGoal}</div></div>
        <div class="stat-tile"><div class="kicker muted">Rows</div><div class="val amber">${state.workouts.length}</div></div>
        <div class="stat-tile"><div class="kicker muted">Meters</div><div class="val sky">${totalMeters >= 1000 ? (totalMeters / 1000).toFixed(1) + 'k' : totalMeters + 'm'}</div></div>
        <div class="stat-tile"><div class="kicker muted">Kcal</div><div class="val amber">${totalKcal}</div></div>
      </div>

      <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>

      <div class="card clickable stack" id="open-briefing-card">
        <div class="row-between">
          <span class="kicker ${rec.awaitingBaselineBenchmark || rec.isAdaptiveAdjustment ? 'amber' : 'teal'}">
            ${rec.awaitingBaselineBenchmark ? 'SESSION 1 • BENCHMARK' : rec.isAdaptiveAdjustment ? 'ADAPTED SESSION' : 'NEXT SESSION'}
          </span>
          <span class="muted">${w.targetDurationMinutes} min • ${w.targetSpmMin}–${w.targetSpmMax} spm</span>
        </div>
        <div class="title-md">${escapeHtml(w.title)}</div>
        ${renderProfileBars(w.blocks)}
        <div class="muted">${escapeHtml(rec.adaptationSummary)}</div>
        <div class="grid-2">
          <button class="btn outline" id="btn-briefing" type="button">Briefing & +Time</button>
          <button class="btn" id="btn-start-next" type="button">▶ Start Row</button>
        </div>
      </div>

      <div class="card row-between">
        <div class="stack-sm">
          <span class="kicker sky">CONCEPT2 SETUP & DRAG FACTOR</span>
          <span class="muted">Target 115–125 drag (damper ~4–5), footplates & PM5 pairing.</span>
        </div>
        <button class="btn outline sm" id="btn-setup-guide" type="button">Guide</button>
      </div>

      ${latest ? `
        <div class="card clickable stack-sm" id="btn-last-debrief">
          <div class="row-between">
            <span class="kicker amber">★ LAST SESSION DEBRIEF</span>
            <span class="sky" style="font-size:11px">Tap to view →</span>
          </div>
          <div class="muted">${escapeHtml(latest.title)} • ${latest.distanceMeters}m • ${RowingMath.formatPace(latest.avgPaceSec500)}/500m • ${latest.calories} kcal</div>
          <div class="title-sm amber">${escapeHtml(latest.microWins?.[0]?.title || 'Session completed')}</div>
        </div>
      ` : ''}
    </div>`;
}

function renderLiveTab() {
  const isActive = telemetry.state === 'CONNECTED' || telemetry.state === 'SIMULATING';
  const liveCalHr = RowingMath.caloriesPerHour(telemetry.watts);
  const w = activeWorkout || recommendNextWorkout(state.workouts, state.plan, state.profile).workout;
  const blocks = w?.blocks || [];
  const totalSec = Math.max(60, blocks.reduce((s, b) => s + b.durationSeconds, 0));
  const remainingTotal = Math.max(0, Math.round(totalSec - telemetry.elapsedSeconds));

  let acc = 0, curBlock = blocks[0];
  let blockRemaining = 0;
  for (const b of blocks) {
    acc += b.durationSeconds;
    if (telemetry.elapsedSeconds < acc) {
      curBlock = b;
      blockRemaining = Math.max(0, Math.round(acc - telemetry.elapsedSeconds));
      break;
    }
    curBlock = b;
  }

  // Live target range badges (SPM, HR Zone, Pace)
  const spm = telemetry.strokeRateSpm;
  const spmBadge = !curBlock || spm < 10
    ? { text: curBlock ? `Target ${curBlock.targetSpmMin}–${curBlock.targetSpmMax}` : '--', cls: 'muted' }
    : spm < curBlock.targetSpmMin
      ? { text: `↑ Pick up (${curBlock.targetSpmMin}–${curBlock.targetSpmMax})`, cls: 'sky' }
      : spm > curBlock.targetSpmMax
        ? { text: `↓ Ease rate (${curBlock.targetSpmMin}–${curBlock.targetSpmMax})`, cls: 'coral' }
        : { text: `In Zone ✓ (${curBlock.targetSpmMin}–${curBlock.targetSpmMax})`, cls: 'teal' };

  const hrZone = classifyHrZone(telemetry.heartRateBpm);
  const hrBadge = hrZone
    ? `<div class="zone-pill ${hrZone.cls}">${hrZone.label}</div>`
    : `<div class="zone-pill muted">Target Z2: 120–138</div>`;

  const adaptive = evaluateAdaptivePace(state.workouts);
  const refPace = adaptive.referencePaceSec500;
  let paceBadge = '<div class="zone-pill sky">Conversational Zone 2 (Benchmark)</div>';
  if (refPace && telemetry.currentPaceSec500 > 60) {
    const targetPace = w?.workoutType === 'INTERVALS' ? refPace - 4 : refPace;
    const diff = telemetry.currentPaceSec500 - targetPace;
    if (Math.abs(diff) <= 3.5) paceBadge = `<div class="zone-pill teal">On Target ✓ (~${RowingMath.formatPace(targetPace)})</div>`;
    else if (diff < -3.5) paceBadge = `<div class="zone-pill amber">Faster than target (~${RowingMath.formatPace(targetPace)})</div>`;
    else paceBadge = `<div class="zone-pill sky">Slightly easier (~${RowingMath.formatPace(targetPace)})</div>`;
  }

  return `
    <div class="stack">
      <div class="row-between">
        <div>
          <div class="title-md">${escapeHtml(w?.title || 'Live Concept2 PM5')}</div>
          <div class="muted">${escapeHtml(telemetry.statusMessage)}</div>
        </div>
        <button class="btn outline sm" id="btn-live-drag" type="button">
          ${telemetry.dragFactor ? `Drag ${telemetry.dragFactor}` : 'Setup'}
        </button>
      </div>

      ${!isActive ? `
        <div class="grid-2">
          <button class="btn" id="btn-connect-pm5" type="button">ᛒ Connect PM5</button>
          <button class="btn outline" id="btn-demo-pm5" type="button">▶ Demo PM5</button>
        </div>
      ` : ''}

      ${blocks.length ? `
        <div class="card stack-sm">
          <div class="row-between">
            <span class="kicker ${workoutCompletedAnnounced ? 'amber' : 'teal'}">
              ${workoutCompletedAnnounced ? '★ RUN COMPLETE' : `${escapeHtml(curBlock?.name || 'ACTIVE')} • ${RowingMath.formatDuration(blockRemaining)} left`}
            </span>
            <span class="muted">Total left: ${RowingMath.formatDuration(remainingTotal)}</span>
          </div>
          ${renderProfileBars(blocks, telemetry.elapsedSeconds)}
          ${isActive ? `
            <div class="row-between" style="margin-top:4px">
              <span class="muted">Feeling strong? Extend live:</span>
              <button class="btn outline sm" id="btn-extend-live-5" type="button">+5 min</button>
            </div>
          ` : ''}
        </div>
      ` : ''}

      ${liveCue ? `
        <div class="card stack-sm">
          <span class="kicker ${liveCue.tone}">LIVE COACH • ${escapeHtml(liveCue.headline)}</span>
          <div style="font-size:13px;line-height:1.45">${escapeHtml(liveCue.detail)}</div>
        </div>
      ` : ''}

      <div class="card pace-hero">
        <div class="kicker muted">CURRENT PACE / 500M</div>
        <div class="big-pace">${RowingMath.formatPace(telemetry.currentPaceSec500)}</div>
        <div class="muted">Avg ${RowingMath.formatPace(telemetry.avgPaceSec500)} • ${telemetry.watts} W</div>
        ${paceBadge}
      </div>

      <div class="grid-2">
        <div class="metric-box"><div class="kicker muted">TIME</div><div class="val">${RowingMath.formatDuration(telemetry.elapsedSeconds)}</div></div>
        <div class="metric-box"><div class="kicker muted">DISTANCE</div><div class="val sky">${Math.round(telemetry.distanceMeters)} m</div></div>
        <div class="metric-box">
          <div class="kicker muted">STROKE RATE</div>
          <div class="val amber">${telemetry.strokeRateSpm} spm</div>
          <div class="zone-pill ${spmBadge.cls}">${spmBadge.text}</div>
        </div>
        <div class="metric-box">
          <div class="kicker muted">HEART RATE</div>
          <div class="val coral">${telemetry.heartRateBpm ? `${telemetry.heartRateBpm} bpm` : '-- bpm'}</div>
          ${hrBadge}
        </div>
        <div class="metric-box"><div class="kicker muted">CALORIES</div><div class="val amber">${telemetry.calories} kcal</div></div>
        <div class="metric-box"><div class="kicker muted">CAL / HR</div><div class="val teal">${liveCalHr > 0 ? `${liveCalHr} /hr` : '-- /hr'}</div></div>
      </div>

      ${isActive ? `
        <div class="row">
          <button class="btn full" id="btn-finish-live" type="button">✓ Finish & Save Row</button>
          <button class="btn danger" id="btn-stop-live" type="button">Stop</button>
        </div>
      ` : ''}
    </div>`;
}

function renderPlanTab() {
  const items = state.plan.map((p) => `
    <div class="card stack-sm">
      <div class="row-between">
        <span class="kicker ${p.completedWorkoutId ? 'teal' : 'amber'}">WEEK ${p.weekNumber} • ${p.dateStr}</span>
        <span class="muted">${p.completedWorkoutId ? '✓ Done' : `${p.targetDurationMinutes} min`}</span>
      </div>
      <div class="title-sm">${escapeHtml(p.title)}</div>
      <div class="muted">${escapeHtml(p.subtitle)}</div>
      ${renderProfileBars(p.blocks)}
      ${!p.completedWorkoutId ? `
        <div class="row" style="margin-top:4px">
          <button class="btn sm" data-start-plan="${p.id}" type="button" style="flex:1">▶ Row This</button>
          <button class="btn outline sm" data-ics-plan="${p.id}" type="button">📅 Calendar</button>
        </div>
      ` : ''}
    </div>`).join('');

  return `
    <div class="stack">
      <div class="row-between">
        <div>
          <div class="title-lg">12-Week Plan</div>
          <div class="muted">W1–W2 pure Zone 2 → W3–W12 Pete Plan progression</div>
        </div>
      </div>
      ${items}
    </div>`;
}

function renderAnalyticsTab() {
  const an = buildAnalytics(state.workouts);
  const latest = state.workouts[0];
  const wPerKg = latest && latest.avgWatts > 0 ? (latest.avgWatts / (latest.weightKgAtTime || state.profile.currentWeightKg)).toFixed(2) : '--';
  const eff = state.workouts.find((w) => w.avgHeartRate > 60 && w.avgWatts > 0);
  const wPerBpm = eff ? (eff.avgWatts / eff.avgHeartRate).toFixed(2) : '--';
  const totalKcal = state.workouts.reduce((s, w) => s + (w.calories || 0), 0);
  const zColors = ['var(--sky)', 'var(--teal)', 'var(--amber)', '#f97316', 'var(--coral)'];

  const zoneHtml = an.zones.map((z, i) => `
    <div class="stack-sm">
      <div class="row-between" style="font-size:12px">
        <span>${z.label}</span>
        <span class="muted">${z.minutes}m (${Math.round(z.frac * 100)}%)</span>
      </div>
      <div class="progress-track"><div class="progress-fill" style="width:${Math.round(z.frac * 100)}%;background:${zColors[i]}"></div></div>
    </div>`).join('');

  const historyHtml = state.workouts.length === 0
    ? `<div class="card muted">No workouts yet. Connect your PM5, try Demo PM5, or log a manual row.</div>`
    : state.workouts.map((w) => `
        <div class="card clickable stack-sm" data-debrief-id="${w.id}">
          <div class="row-between">
            <span class="title-sm">${escapeHtml(w.title)}</span>
            <span class="muted">${new Date(w.timestamp).toLocaleDateString()}</span>
          </div>
          <div class="teal" style="font-size:12px;font-weight:700">
            ${w.distanceMeters}m • ${RowingMath.formatDuration(w.durationSeconds)} • ${RowingMath.formatPace(w.avgPaceSec500)}/500m • ${w.avgWatts}W • ${w.calories} kcal${w.avgHeartRate ? ` • ${w.avgHeartRate} bpm` : ''}
          </div>
          ${w.microWins?.[0] ? `<div class="muted amber">★ ${escapeHtml(w.microWins[0].title)}</div>` : ''}
        </div>`).join('');

  return `
    <div class="stack">
      <div>
        <div class="title-lg">Analytics & Progress</div>
        <div class="muted">Elevate-style Fitness / Fatigue / Form • ${state.profile.currentWeightKg.toFixed(1)} kg / ${state.profile.heightCm} cm</div>
      </div>

      <div class="row">
        <button class="btn outline sm" id="btn-log-weight" type="button" style="flex:1">+ Weight</button>
        <button class="btn outline sm" id="btn-log-manual" type="button" style="flex:1">+ Manual</button>
        <button class="btn outline sm" id="btn-import-csv" type="button" style="flex:1">↑ CSV</button>
      </div>

      <div class="card stack">
        <div class="row-between">
          <span class="kicker teal">FITNESS & FRESHNESS (35D)</span>
          <span class="muted">7d Load: ${an.stress7d} RSS</span>
        </div>
        <div class="row-between">
          <div><div class="kicker muted">FITNESS (CTL)</div><div class="title-md teal">${an.fitness.toFixed(1)}</div></div>
          <div><div class="kicker muted">FATIGUE (ATL)</div><div class="title-md coral">${an.fatigue.toFixed(1)}</div></div>
          <div><div class="kicker muted">FORM (TSB)</div><div class="title-md amber">${an.form >= 0 ? '+' : ''}${an.form.toFixed(1)}</div></div>
        </div>
        <canvas id="pmc-canvas" class="chart" width="440" height="140"></canvas>
        <div class="subcard">
          <div class="title-sm ${an.formStatus.color}">${an.formStatus.title}</div>
          <div class="muted">${an.formStatus.sub}</div>
        </div>
      </div>

      <div class="card stack-sm">
        <span class="kicker teal">INTENSITY ZONE DISTRIBUTION</span>
        ${zoneHtml}
      </div>

      <div class="grid-4">
        <div class="stat-tile"><div class="kicker muted">Weight</div><div class="val sky" style="font-size:15px">${state.profile.currentWeightKg.toFixed(1)}</div></div>
        <div class="stat-tile"><div class="kicker muted">W/kg</div><div class="val teal" style="font-size:15px">${wPerKg}</div></div>
        <div class="stat-tile"><div class="kicker muted">W/BPM</div><div class="val coral" style="font-size:15px">${wPerBpm}</div></div>
        <div class="stat-tile"><div class="kicker muted">Kcal</div><div class="val amber" style="font-size:15px">${totalKcal}</div></div>
      </div>

      <div class="title-sm">Workout History (${state.workouts.length})</div>
      ${historyHtml}
    </div>`;
}

function renderSettingsTab() {
  const p = state.profile;
  return `
    <div class="stack">
      <div class="title-lg">Coach & Backup Settings</div>

      <div class="card stack">
        <span class="kicker teal">GOOGLE DRIVE BACKUP (LOCAL-FIRST)</span>
        <div class="subcard muted" style="font-size:12px">
          <b>How to save to Google Drive:</b><br/>
          1. Tap <b>Save to Drive</b> below.<br/>
          2. In Android's Share sheet, tap <b>Drive (Save to Drive)</b> → pick a folder (e.g. <code>My Drive/ErgCoach</code>) → tap <b>Save</b>.<br/>
          3. To restore on any phone: tap <b>Restore Backup</b> → ☰ → <b>Drive</b> → pick <code>ergcoach_backup.json</code>.
          ${p.lastBackupIso ? `<br/><br/><span class="teal">Last backup: ${new Date(p.lastBackupIso).toLocaleString()}</span>` : ''}
        </div>
        <div class="grid-2">
          <button class="btn" id="btn-export-backup" type="button">Save to Drive</button>
          <button class="btn outline" id="btn-restore-backup" type="button">Restore Backup</button>
        </div>
      </div>

      <div class="card stack">
        <span class="kicker teal">PROFILE & SCHEDULE</span>
        <div>
          <label class="field-label">Your Name</label>
          <input id="set-name" type="text" value="${escapeHtml(p.name)}" />
        </div>
        <div class="grid-2">
          <div>
            <label class="field-label">Height (cm)</label>
            <input id="set-height" type="number" value="${p.heightCm}" />
          </div>
          <div>
            <label class="field-label">Current Weight (kg)</label>
            <input id="set-weight" type="number" step="0.1" value="${p.currentWeightKg}" />
          </div>
        </div>

        <div class="stack-sm">
          <label class="field-label">Workouts per week</label>
          <div class="chip-row">
            ${[2, 3, 4].map((n) => `<button type="button" class="chip ${p.targetWorkoutsPerWeek === n ? 'active' : ''}" data-wk-days="${n}">${n}× / wk</button>`).join('')}
          </div>
        </div>

        <div class="stack-sm">
          <div class="row-between">
            <label class="field-label" style="margin:0">Target session length</label>
            <span class="title-sm teal" id="len-slider-val">${p.preferredDurationMinutes} min</span>
          </div>
          <input id="set-len-slider" type="range" min="15" max="45" step="5" value="${p.preferredDurationMinutes}" />
        </div>

        <label class="row-between" style="cursor:pointer">
          <span style="font-size:13px">Live Voice Coach (Speech)</span>
          <input id="set-voice" type="checkbox" ${p.voiceCoachEnabled ? 'checked' : ''} />
        </label>

        <div class="grid-2">
          <button class="btn" id="btn-save-settings" type="button">Save Settings</button>
          <button class="btn outline" id="btn-rebuild-plan" type="button">Save & Rebuild Plan</button>
        </div>
      </div>

      <button class="btn danger full" id="btn-ask-clear" type="button">Clear Demo PM5 Test Rows & Reset Plan</button>
    </div>`;
}

function drawPmcChart() {
  const canvas = document.getElementById('pmc-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const an = buildAnalytics(state.workouts);
  const pts = an.pmc;
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  if (pts.length < 2) return;

  const vals = pts.flatMap((p) => [p.fitness, p.fatigue, p.form]).concat([0, 10]);
  const minV = Math.min(...vals), maxV = Math.max(...vals);
  const range = Math.max(10, maxV - minV);
  const yFor = (v) => h - 10 - ((v - minV) / range) * (h - 20);
  const stepX = (w - 20) / (pts.length - 1);

  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(10, yFor(0));
  ctx.lineTo(w - 10, yFor(0));
  ctx.stroke();

  const drawLine = (fn, color, lw) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = 10 + i * stepX;
      const y = yFor(fn(p));
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
  };
  drawLine((p) => p.form, '#f59e0b', 2);
  drawLine((p) => p.fatigue, '#fb7185', 2.5);
  drawLine((p) => p.fitness, '#14b8a6', 3.5);
}

function renderModal() {
  const root = document.getElementById('modal-root');
  if (!activeModal) { root.innerHTML = ''; return; }

  if (activeModal.type === 'briefing') {
    const rec = activeModal.payload.rec;
    const extra = activeModal.payload.extraMin || 0;
    const adj = extendWorkout(rec.workout, extra);
    root.innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal stack">
          <div>
            <div class="title-md teal">${escapeHtml(adj.title)}</div>
            <div class="muted">${adj.targetDurationMinutes} min • ${adj.targetSpmMin}–${adj.targetSpmMax} spm</div>
          </div>
          ${renderProfileBars(adj.blocks)}
          <div class="stack-sm">
            <span class="kicker sky">FEELING GOOD? ADJUST LENGTH</span>
            <div class="chip-row">
              ${[0, 5, 10].map((m) => `<button type="button" class="chip ${extra === m ? 'active' : ''}" data-extra-min="${m}">${m === 0 ? 'Standard' : `+${m} min`}</button>`).join('')}
            </div>
          </div>
          <div class="subcard"><div class="kicker sky">PLAN</div><div style="font-size:12px;margin-top:3px">${escapeHtml(rec.conciseGoal)}</div></div>
          <div class="subcard"><div class="kicker teal">WHY</div><div style="font-size:12px;margin-top:3px">${escapeHtml(rec.conciseWhy)}</div></div>
          <div class="subcard"><div class="kicker amber">BRIEFING</div><div style="font-size:12px;margin-top:3px">${escapeHtml(rec.conciseBriefing)}</div></div>
          <div class="muted" style="font-size:11px">${escapeHtml(rec.safetyNote)}</div>
          <div class="row">
            <button class="btn outline sm" id="m-close" type="button">Close</button>
            <button class="btn outline sm" id="m-ics" type="button">📅</button>
            <button class="btn" id="m-start" type="button" style="flex:1">▶ Start Row</button>
          </div>
        </div>
      </div>`;
    root.querySelectorAll('[data-extra-min]').forEach((b) => {
      b.onclick = () => { activeModal.payload.extraMin = Number(b.dataset.extraMin); renderModal(); };
    });
    document.getElementById('m-close').onclick = closeModal;
    document.getElementById('m-ics').onclick = () => buildIcsDownload(adj);
    document.getElementById('m-start').onclick = () => { startLiveWorkout(adj); closeModal(); };
  }

  if (activeModal.type === 'setup') {
    const df = telemetry.dragFactor;
    const advice = !df
      ? 'Target 115–125 for your comeback. Connect your PM5 on Live Erg and pull 4 strokes to see live Drag Factor!'
      : df < 110 ? `Light flywheel (${df}). Slide damper UP slightly (toward 4–5).`
      : df <= 125 ? `Sweet Spot (${df})! Smooth, back-friendly aerobic resistance. Leave the damper here.`
      : df <= 135 ? `Slightly firm (${df}). Fine for power work, or nudge down 1 notch for steady state.`
      : `Too heavy (${df}) for steady state. Slide damper DOWN toward 4–5 to protect your lower back.`;

    root.innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal stack">
          <div class="title-md teal">Concept2 Setup & Drag Factor</div>
          <div class="subcard stack-sm">
            <div class="row-between">
              <span class="kicker sky">LIVE PM5 DRAG FACTOR</span>
              <span class="title-md ${df && df >= 115 && df <= 125 ? 'teal' : 'amber'}">${df || 'Not connected'}</span>
            </div>
            <div class="muted">${advice}</div>
          </div>
          <div class="subcard"><div class="title-sm amber">1. Calibrate Drag Factor (Not Damper!)</div><div class="muted" style="margin-top:4px">On PM5: More Options → Display Drag Factor → row 5 normal strokes → adjust damper (usually 4–5) until PM5 reads 115–125. Avoid damper 10.</div></div>
          <div class="subcard"><div class="title-sm amber">2. Footplate Strap Height</div><div class="muted" style="margin-top:4px">Strap across the widest part of the ball of your foot (typically setting 3 or 4 at 178 cm).</div></div>
          <div class="subcard"><div class="title-sm amber">3. PM5 Bluetooth & HR Pairing</div><div class="muted" style="margin-top:4px">Wake PM5 → Connect (or More Options → Turn Wireless ON). Pair any Bluetooth HR strap to the PM5 via Connect Heart Rate.</div></div>
          <div class="row">
            <button class="btn outline" id="m-close" type="button" style="flex:1">Got It</button>
            <button class="btn" id="m-go-live" type="button" style="flex:1">Check Live on PM5</button>
          </div>
        </div>
      </div>`;
    document.getElementById('m-close').onclick = closeModal;
    document.getElementById('m-go-live').onclick = () => { closeModal(); currentTab = 'live'; render(); };
  }

  if (activeModal.type === 'finish') {
    root.innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal stack">
          <div class="title-md teal">Finish & Rate Effort</div>
          <div class="stack-sm">
            <div class="row-between"><span class="muted">Effort (RPE 1–10)</span><span class="title-sm amber" id="rpe-lbl">6 / 10</span></div>
            <input id="finish-rpe" type="range" min="1" max="10" value="6" />
          </div>
          <div>
            <label class="field-label">Quick note (optional)</label>
            <input id="finish-note" type="text" placeholder="e.g. Felt smooth, steady leg drive" />
          </div>
          <div class="row">
            <button class="btn outline" id="m-close" type="button" style="flex:1">Keep Rowing</button>
            <button class="btn" id="m-save-live" type="button" style="flex:1">Save & Debrief</button>
          </div>
        </div>
      </div>`;
    const slider = document.getElementById('finish-rpe');
    slider.oninput = () => { document.getElementById('rpe-lbl').textContent = `${slider.value} / 10`; };
    document.getElementById('m-close').onclick = closeModal;
    document.getElementById('m-save-live').onclick = () => {
      saveLiveSession(Number(slider.value), document.getElementById('finish-note').value);
    };
  }

  if (activeModal.type === 'debrief') {
    const { workout: w, analysis, adaptation } = activeModal.payload;
    const splits = w.splits || [];
    const calHr = RowingMath.caloriesPerHour(w.avgWatts || 0);
    const wPerBpm = (w.avgHeartRate > 60 && w.avgWatts > 0) ? (w.avgWatts / w.avgHeartRate).toFixed(2) : '--';
    const wPerKg = (w.avgWatts > 0 && w.weightKgAtTime > 40) ? (w.avgWatts / w.weightKgAtTime).toFixed(2) : '--';
    const hrZone = classifyHrZone(w.avgHeartRate);
    const winsToShow = (w.microWins && w.microWins.length > 0) ? w.microWins : analysis.microWins;

    // Pacing & HR insight calculation
    let pacingNote = 'Steady pacing recorded.';
    if (splits.length >= 2) {
      const paces = splits.map((s) => s.paceSec500).filter((p) => p > 60);
      const fastest = Math.min(...paces);
      const slowest = Math.max(...paces);
      const hrs = splits.map((s) => s.heartRate).filter((h) => h > 50);
      const peakHr = hrs.length ? Math.max(...hrs) : w.maxHeartRate;
      const lastHr = hrs.length ? hrs[hrs.length - 1] : null;
      const dropStr = (peakHr && lastHr && peakHr - lastHr >= 5)
        ? ` HR recovered ${peakHr - lastHr} bpm (${peakHr} → ${lastHr} bpm).`
        : '';
      pacingNote = `Split range: ${RowingMath.formatPace(fastest)} fastest to ${RowingMath.formatPace(slowest)} slowest.${dropStr}`;
    }

    const splitsTableHtml = splits.length ? `
      <div class="subcard stack-sm">
        <div class="row-between">
          <span class="kicker sky">PACE & HEART RATE BY SPLIT</span>
          <span class="muted" style="font-size:10px"><span class="teal">■ Pace</span> &nbsp;<span class="coral">■ HR</span></span>
        </div>
        <canvas id="debrief-splits-canvas" class="chart" width="420" height="120"></canvas>
        <table class="splits-table">
          <thead>
            <tr><th>#</th><th>Dist</th><th>Pace</th><th>W</th><th>SPM</th><th>HR</th></tr>
          </thead>
          <tbody>
            ${splits.map((s) => {
              const z = classifyHrZone(s.heartRate);
              return `<tr>
                <td class="muted">${s.index}</td>
                <td>${s.distanceMeters}m</td>
                <td class="teal" style="font-weight:700">${RowingMath.formatPace(s.paceSec500)}</td>
                <td>${s.watts || '--'}</td>
                <td class="amber">${s.strokeRate || '--'}</td>
                <td class="${z ? z.cls : 'muted'}" style="font-weight:700">${s.heartRate || '--'}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>` : '';

    root.innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal stack">
          <div>
            <div class="title-md teal">Session Debriefing</div>
            <div class="muted">${escapeHtml(w.title)} • ${RowingMath.formatDuration(w.durationSeconds)} • RPE ${w.rpe}/10</div>
          </div>

          <div class="grid-4">
            <div class="subcard" style="text-align:center"><div class="kicker muted">Meters</div><div class="title-sm teal">${w.distanceMeters}m</div></div>
            <div class="subcard" style="text-align:center"><div class="kicker muted">Avg Split</div><div class="title-sm teal">${RowingMath.formatPace(w.avgPaceSec500)}</div></div>
            <div class="subcard" style="text-align:center"><div class="kicker muted">Best</div><div class="title-sm sky">${RowingMath.formatPace(w.bestPaceSec500 || w.avgPaceSec500)}</div></div>
            <div class="subcard" style="text-align:center"><div class="kicker muted">Kcal</div><div class="title-sm amber">${w.calories}</div></div>
          </div>

          <div class="grid-4">
            <div class="subcard" style="text-align:center"><div class="kicker muted">Avg HR</div><div class="title-sm ${hrZone ? hrZone.cls : 'coral'}">${w.avgHeartRate || '--'}</div></div>
            <div class="subcard" style="text-align:center"><div class="kicker muted">Max HR</div><div class="title-sm coral">${w.maxHeartRate || '--'}</div></div>
            <div class="subcard" style="text-align:center"><div class="kicker muted">SPM</div><div class="title-sm amber">${w.avgStrokeRate || '--'}</div></div>
            <div class="subcard" style="text-align:center"><div class="kicker muted">Drag</div><div class="title-sm ${w.dragFactor >= 115 && w.dragFactor <= 125 ? 'teal' : 'sky'}">${w.dragFactor || '--'}</div></div>
          </div>

          <div class="row-between muted" style="font-size:11px;padding:0 2px">
            <span>Power: <b class="teal">${w.avgWatts}W</b> (${wPerKg} W/kg)</span>
            <span>Efficiency: <b class="coral">${wPerBpm} W/BPM</b></span>
            <span>Burn: <b class="amber">${calHr} cal/hr</b></span>
          </div>

          ${splitsTableHtml}

          <div class="subcard">
            <div class="kicker teal">PACING & HEART-RATE ANALYSIS</div>
            <div style="font-size:12px;margin-top:3px;line-height:1.45">${escapeHtml(pacingNote)} ${hrZone ? `Overall effort sat in <b>${hrZone.label}</b>.` : ''}</div>
          </div>

          <span class="kicker amber">MICRO-WINS</span>
          ${winsToShow.map((m) => `
            <div class="subcard">
              <div class="title-sm amber">${escapeHtml(m.badge)} • ${escapeHtml(m.title)}</div>
              <div class="muted" style="margin-top:2px">${escapeHtml(m.detail)}</div>
            </div>`).join('')}

          <div class="subcard">
            <div class="kicker sky">PLAN ADAPTATION & NEXT STEP</div>
            <div style="font-size:12px;font-weight:700;margin-top:3px">${escapeHtml(adaptation)}</div>
            <div class="muted" style="margin-top:3px">${escapeHtml(analysis.nextFocusTip)}</div>
          </div>
          <button class="btn full" id="m-close" type="button">Done</button>
        </div>
      </div>`;
    if (splits.length >= 2) drawDebriefSplitsChart(splits);
    document.getElementById('m-close').onclick = closeModal;
  }

  if (activeModal.type === 'weight') {
    root.innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal stack">
          <div class="title-md teal">Log Weight Check-In</div>
          <div><label class="field-label">Weight (kg)</label><input id="w-kg" type="number" step="0.1" value="${state.profile.currentWeightKg}" /></div>
          <div><label class="field-label">Note (optional)</label><input id="w-note" type="text" placeholder="Morning check-in" /></div>
          <div class="row">
            <button class="btn outline" id="m-close" type="button" style="flex:1">Cancel</button>
            <button class="btn" id="m-save-w" type="button" style="flex:1">Save</button>
          </div>
        </div>
      </div>`;
    document.getElementById('m-close').onclick = closeModal;
    document.getElementById('m-save-w').onclick = () => {
      const kg = Number(document.getElementById('w-kg').value);
      if (kg >= 40 && kg <= 250) {
        state.weights.unshift({ id: `w_${Date.now()}`, timestamp: Date.now(), weightKg: kg, note: document.getElementById('w-note').value.trim() });
        state.profile.currentWeightKg = kg;
        saveState();
        closeModal();
        showToast(`Weight logged (${kg.toFixed(1)} kg)`);
        render();
      }
    };
  }

  if (activeModal.type === 'manual') {
    root.innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal stack">
          <div class="title-md teal">Log Manual Workout</div>
          <div><label class="field-label">Title</label><input id="man-title" type="text" value="Steady Erg Row" /></div>
          <div class="grid-2">
            <div><label class="field-label">Minutes</label><input id="man-min" type="number" value="18" /></div>
            <div><label class="field-label">Meters</label><input id="man-dist" type="number" value="3800" /></div>
          </div>
          <div class="grid-2">
            <div><label class="field-label">Avg SPM</label><input id="man-spm" type="number" value="20" /></div>
            <div><label class="field-label">Avg HR (opt)</label><input id="man-hr" type="number" placeholder="135" /></div>
          </div>
          <div><label class="field-label">Effort (RPE 1–10)</label><input id="man-rpe" type="number" min="1" max="10" value="6" /></div>
          <div class="row">
            <button class="btn outline" id="m-close" type="button" style="flex:1">Cancel</button>
            <button class="btn" id="m-save-man" type="button" style="flex:1">Save & Debrief</button>
          </div>
        </div>
      </div>`;
    document.getElementById('m-close').onclick = closeModal;
    document.getElementById('m-save-man').onclick = () => {
      const mins = Math.max(1, Number(document.getElementById('man-min').value) || 18);
      const dist = Math.max(100, Number(document.getElementById('man-dist').value) || 3500);
      const spm = Number(document.getElementById('man-spm').value) || 20;
      const hr = Number(document.getElementById('man-hr').value) || null;
      const rpe = Math.min(10, Math.max(1, Number(document.getElementById('man-rpe').value) || 6));
      const title = document.getElementById('man-title').value.trim() || 'Manual Erg Row';
      const durSec = mins * 60;
      const pace = (durSec / dist) * 500;
      const watts = RowingMath.paceToWatts(pace);
      const cals = RowingMath.estimateCalories(watts, durSec);
      recordWorkout({
        source: 'MANUAL',
        title,
        durationSeconds: durSec,
        distanceMeters: dist,
        avgPaceSec500: pace,
        avgWatts: watts,
        avgStrokeRate: spm,
        avgHeartRate: hr,
        calories: cals,
        rpe,
        splits: []
      });
    };
  }

  if (activeModal.type === 'confirmStop') {
    root.innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal stack">
          <div class="title-md amber">Save Your Row?</div>
          <div class="muted">You have logged <b>${Math.round(telemetry.distanceMeters)}m</b> (${RowingMath.formatDuration(telemetry.elapsedSeconds)}). Do you want to save this session or discard it?</div>
          <div class="row">
            <button class="btn danger" id="m-discard" type="button" style="flex:1">Discard</button>
            <button class="btn" id="m-save-instead" type="button" style="flex:1">✓ Save Row</button>
          </div>
          <button class="btn outline full sm" id="m-close" type="button">Keep Rowing</button>
        </div>
      </div>`;
    document.getElementById('m-close').onclick = closeModal;
    document.getElementById('m-discard').onclick = () => {
      pm5.stop();
      liveCue = null;
      workoutCompletedAnnounced = false;
      closeModal();
      render();
    };
    document.getElementById('m-save-instead').onclick = () => {
      activeModal = { type: 'finish' };
      renderModal();
    };
  }

  if (activeModal.type === 'confirmClear') {
    root.innerHTML = `
      <div class="modal-backdrop" id="modal-bg">
        <div class="modal stack">
          <div class="title-md coral">Confirm Reset</div>
          <div class="muted">Remove all Demo PM5 test rows and reset your 12-week plan? Real PM5 and manual workouts will be kept.</div>
          <div class="row">
            <button class="btn outline" id="m-close" type="button" style="flex:1">Cancel</button>
            <button class="btn danger" id="m-confirm-clear" type="button" style="flex:1">Confirm Reset</button>
          </div>
        </div>
      </div>`;
    document.getElementById('m-close').onclick = closeModal;
    document.getElementById('m-confirm-clear').onclick = () => {
      state.workouts = state.workouts.filter((w) => w.source !== 'PM5_SIM');
      const ad = evaluateAdaptivePace(state.workouts);
      state.plan = generateTwelveWeekPlan(state.profile, ad.referencePaceSec500);
      saveState();
      closeModal();
      showToast('Demo rows cleared & 12-week plan reset.');
      render();
    };
  }

  const bg = document.getElementById('modal-bg');
  if (bg) bg.onclick = (e) => { if (e.target === bg) closeModal(); };
}

function drawDebriefSplitsChart(splits) {
  const canvas = document.getElementById('debrief-splits-canvas');
  if (!canvas || splits.length < 2) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const pad = 16;
  const stepX = (w - pad * 2) / (splits.length - 1);

  // Pace series (faster = lower sec/500m -> plotted HIGHER)
  const paces = splits.map((s) => s.paceSec500).filter((p) => p > 60);
  if (paces.length >= 2) {
    const minP = Math.min(...paces) - 4;
    const maxP = Math.max(...paces) + 4;
    const rangeP = Math.max(8, maxP - minP);
    ctx.strokeStyle = '#14b8a6';
    ctx.lineWidth = 3;
    ctx.beginPath();
    splits.forEach((s, i) => {
      const x = pad + i * stepX;
      const y = pad + ((s.paceSec500 - minP) / rangeP) * (h - pad * 2);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    splits.forEach((s, i) => {
      const x = pad + i * stepX;
      const y = pad + ((s.paceSec500 - minP) / rangeP) * (h - pad * 2);
      ctx.fillStyle = '#14b8a6';
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  // Heart rate series (higher bpm -> plotted HIGHER)
  const hrs = splits.map((s) => s.heartRate).filter((v) => v > 50);
  if (hrs.length >= 2) {
    const minH = Math.min(...hrs) - 6;
    const maxH = Math.max(...hrs) + 6;
    const rangeH = Math.max(12, maxH - minH);
    ctx.strokeStyle = '#fb7185';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    splits.forEach((s, i) => {
      if (!s.heartRate) return;
      const x = pad + i * stepX;
      const y = h - pad - ((s.heartRate - minH) / rangeH) * (h - pad * 2);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    splits.forEach((s, i) => {
      if (!s.heartRate) return;
      const x = pad + i * stepX;
      const y = h - pad - ((s.heartRate - minH) / rangeH) * (h - pad * 2);
      ctx.fillStyle = '#fb7185';
      ctx.beginPath();
      ctx.arc(x, y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    });
  }
}

function closeModal() {
  activeModal = null;
  renderModal();
}

function startLiveWorkout(workout) {
  activeWorkout = workout;
  lastBlockIdx = -1;
  lastMilestone = 0;
  workoutCompletedAnnounced = false;
  liveCue = { headline: workout.title, detail: workout.subtitle, tone: 'teal' };
  currentTab = 'live';
  render();
}

function saveLiveSession(rpe, note) {
  if (telemetry.elapsedSeconds < 10 && telemetry.distanceMeters < 30) {
    showToast('Row at least 10 seconds before saving.');
    return;
  }
  const isDemo = telemetry.state === 'SIMULATING';
  const avgs = pm5.getAverages();
  const dur = Math.max(1, Math.round(telemetry.elapsedSeconds));
  const dist = Math.round(telemetry.distanceMeters);
  const pace = telemetry.avgPaceSec500 > 60 ? telemetry.avgPaceSec500 : dist > 10 ? (dur / dist) * 500 : 150;
  const watts = avgs.avgWatts || RowingMath.paceToWatts(pace);
  const cals = telemetry.calories > 0 ? telemetry.calories : RowingMath.estimateCalories(watts, dur);
  const splits = [...telemetry.splits];
  pm5.stop();

  recordWorkout({
    source: isDemo ? 'PM5_SIM' : 'PM5_BLE',
    title: activeWorkout?.title || 'Concept2 PM5 Row',
    durationSeconds: dur,
    distanceMeters: dist,
    avgPaceSec500: pace,
    avgWatts: watts,
    avgStrokeRate: avgs.avgSpm || 20,
    avgHeartRate: avgs.avgHr || null,
    calories: cals,
    rpe,
    note,
    splits
  });
}

function recordWorkout(data) {
  const isDemo = data.source === 'PM5_SIM';
  const needsBaseline = !evaluateAdaptivePace(state.workouts).referencePaceSec500;
  const workoutType = !isDemo && needsBaseline ? 'BENCHMARK' : (activeWorkout?.workoutType || 'STEADY_STATE');

  const prior = [...state.workouts];
  const draft = {
    id: `row_${Date.now()}`,
    timestamp: Date.now(),
    weightKgAtTime: state.profile.currentWeightKg,
    ...data,
    workoutType
  };
  const analysis = analyzeWorkout(draft, prior, state.profile);
  draft.microWins = analysis.microWins;
  draft.coachSummary = analysis.coachSummary;

  state.workouts.unshift(draft);

  if (!isDemo) {
    const adaptive = evaluateAdaptivePace(state.workouts);
    if (workoutType === 'BENCHMARK') {
      state.plan = generateTwelveWeekPlan(state.profile, draft.avgPaceSec500);
      if (state.plan[0]) state.plan[0].completedWorkoutId = draft.id;
    } else if (activeWorkout?.id) {
      const target = state.plan.find((p) => p.id === activeWorkout.id);
      if (target) target.completedWorkoutId = draft.id;
    }
    saveState();
    activeModal = { type: 'debrief', payload: { workout: draft, analysis, adaptation: adaptive.adaptationSummary } };
  } else {
    saveState();
    const adaptive = evaluateAdaptivePace(state.workouts);
    activeModal = { type: 'debrief', payload: { workout: draft, analysis, adaptation: 'Demo session (does not alter your real Benchmark or plan).' } };
  }
  render();
}

function exportBackupJson() {
  state.profile.lastBackupIso = new Date().toISOString();
  saveState();
  const payload = JSON.stringify({ schemaVersion: 1, exportedAt: state.profile.lastBackupIso, ...state }, null, 2);
  const blob = new Blob([payload], { type: 'application/json' });
  const file = new File([blob], 'ergcoach_backup.json', { type: 'application/json' });

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: 'ErgCoach Backup' })
      .then(() => showToast('Backup shared to Google Drive!'))
      .catch(() => downloadBlob(blob, 'ergcoach_backup.json'));
  } else {
    downloadBlob(blob, 'ergcoach_backup.json');
    showToast('Downloaded ergcoach_backup.json — upload or save to Google Drive.');
  }
}

function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
}

function bindEvents() {
  if (currentTab === 'coach') {
    const rec = recommendNextWorkout(state.workouts, state.plan, state.profile);
    const openBrief = () => { activeModal = { type: 'briefing', payload: { rec, extraMin: 0 } }; renderModal(); };
    document.getElementById('open-briefing-card')?.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      openBrief();
    });
    document.getElementById('btn-briefing')?.addEventListener('click', openBrief);
    document.getElementById('btn-start-next')?.addEventListener('click', () => startLiveWorkout(rec.workout));
    document.getElementById('btn-setup-guide')?.addEventListener('click', () => { activeModal = { type: 'setup' }; renderModal(); });
    document.getElementById('btn-last-debrief')?.addEventListener('click', () => {
      const w = state.workouts[0];
      if (w) openDebrief(w);
    });
  }

  if (currentTab === 'live') {
    document.getElementById('btn-connect-pm5')?.addEventListener('click', () => pm5.connectPm5());
    document.getElementById('btn-demo-pm5')?.addEventListener('click', () => pm5.startSimulator());
    document.getElementById('btn-stop-live')?.addEventListener('click', () => {
      if (telemetry.elapsedSeconds >= 15 || telemetry.distanceMeters >= 50) {
        activeModal = { type: 'confirmStop' };
        renderModal();
      } else {
        pm5.stop();
        liveCue = null;
        workoutCompletedAnnounced = false;
        render();
      }
    });
    document.getElementById('btn-finish-live')?.addEventListener('click', () => { activeModal = { type: 'finish' }; renderModal(); });
    document.getElementById('btn-live-drag')?.addEventListener('click', () => { activeModal = { type: 'setup' }; renderModal(); });
    document.getElementById('btn-extend-live-5')?.addEventListener('click', () => {
      const base = activeWorkout || recommendNextWorkout(state.workouts, state.plan, state.profile).workout;
      activeWorkout = extendWorkout(base, 5);
      workoutCompletedAnnounced = false;
      showToast('Added +5 minutes to your active row!');
      render();
    });
  }

  if (currentTab === 'plan') {
    document.querySelectorAll('[data-start-plan]').forEach((b) => {
      b.onclick = () => {
        const p = state.plan.find((x) => x.id === b.dataset.startPlan);
        if (p) startLiveWorkout(p);
      };
    });
    document.querySelectorAll('[data-ics-plan]').forEach((b) => {
      b.onclick = () => {
        const p = state.plan.find((x) => x.id === b.dataset.icsPlan);
        if (p) buildIcsDownload(p);
      };
    });
  }

  if (currentTab === 'analytics') {
    drawPmcChart();
    document.getElementById('btn-log-weight')?.addEventListener('click', () => { activeModal = { type: 'weight' }; renderModal(); });
    document.getElementById('btn-log-manual')?.addEventListener('click', () => { activeModal = { type: 'manual' }; renderModal(); });
    document.getElementById('btn-import-csv')?.addEventListener('click', () => document.getElementById('csv-file-input').click());
    document.querySelectorAll('[data-debrief-id]').forEach((el) => {
      el.onclick = () => {
        const w = state.workouts.find((x) => x.id === el.dataset.debriefId);
        if (w) openDebrief(w);
      };
    });
  }

  if (currentTab === 'settings') {
    document.getElementById('btn-export-backup')?.addEventListener('click', exportBackupJson);
    document.getElementById('btn-restore-backup')?.addEventListener('click', () => document.getElementById('restore-file-input').click());
    document.getElementById('btn-ask-clear')?.addEventListener('click', () => { activeModal = { type: 'confirmClear' }; renderModal(); });

    document.querySelectorAll('[data-wk-days]').forEach((b) => {
      b.onclick = () => { state.profile.targetWorkoutsPerWeek = Number(b.dataset.wkDays); render(); };
    });
    const slider = document.getElementById('set-len-slider');
    if (slider) {
      slider.oninput = () => {
        state.profile.preferredDurationMinutes = Number(slider.value);
        document.getElementById('len-slider-val').textContent = `${slider.value} min`;
      };
    }

    const applySettings = (rebuild) => {
      state.profile.name = document.getElementById('set-name').value.trim() || 'Rower';
      state.profile.heightCm = Number(document.getElementById('set-height').value) || 178;
      state.profile.currentWeightKg = Number(document.getElementById('set-weight').value) || state.profile.currentWeightKg;
      state.profile.voiceCoachEnabled = document.getElementById('set-voice').checked;
      if (rebuild) {
        const ad = evaluateAdaptivePace(state.workouts);
        state.plan = generateTwelveWeekPlan(state.profile, ad.referencePaceSec500);
      }
      saveState();
      showToast(rebuild ? 'Settings saved & 12-week plan rebuilt!' : 'Settings saved.');
      render();
    };
    document.getElementById('btn-save-settings')?.addEventListener('click', () => applySettings(false));
    document.getElementById('btn-rebuild-plan')?.addEventListener('click', () => applySettings(true));
  }
}

function openDebrief(w) {
  const prior = state.workouts.filter((x) => x.id !== w.id && x.timestamp <= w.timestamp);
  const analysis = analyzeWorkout(w, prior, state.profile);
  const ad = evaluateAdaptivePace(state.workouts);
  activeModal = { type: 'debrief', payload: { workout: w, analysis, adaptation: ad.adaptationSummary } };
  renderModal();
}

function renderNav() {
  const tabs = [
    ['coach', '🏠', 'Coach'],
    ['live', 'ᛒ', 'Live Erg'],
    ['plan', '📅', 'Plan'],
    ['analytics', '📈', 'Analytics'],
    ['settings', '⚙️', 'Settings']
  ];
  const nav = document.getElementById('bottom-nav');
  nav.innerHTML = tabs.map(([id, ico, label]) => `
    <button class="nav-btn ${currentTab === id ? 'active' : ''}" data-tab="${id}" type="button">
      <span class="ico">${ico}</span><span>${label}</span>
    </button>`).join('');
  nav.querySelectorAll('[data-tab]').forEach((b) => {
    b.onclick = () => { currentTab = b.dataset.tab; render(); };
  });
}

function render() {
  const root = document.getElementById('app');
  if (currentTab === 'coach') root.innerHTML = renderCoachTab();
  else if (currentTab === 'live') root.innerHTML = renderLiveTab();
  else if (currentTab === 'plan') root.innerHTML = renderPlanTab();
  else if (currentTab === 'analytics') root.innerHTML = renderAnalyticsTab();
  else root.innerHTML = renderSettingsTab();
  renderNav();
  bindEvents();
  renderModal();
}

// File inputs for Restore JSON & ErgData CSV Import
document.getElementById('restore-file-input').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (parsed.profile) state.profile = parsed.profile;
    if (Array.isArray(parsed.workouts)) state.workouts = parsed.workouts;
    if (Array.isArray(parsed.weights)) state.weights = parsed.weights;
    if (Array.isArray(parsed.plan)) state.plan = parsed.plan;
    saveState();
    showToast(`Restored ${state.workouts.length} workouts!`);
    render();
  } catch (_) {
    showToast('Invalid backup JSON file.');
  }
  e.target.value = '';
});

document.getElementById('csv-file-input').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const lines = (await file.text()).split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) { showToast('CSV file is empty.'); return; }
    const header = lines[0].toLowerCase().split(',').map((h) => h.replace(/"/g, '').trim());
    const distIdx = header.findIndex((h) => h.includes('distance'));
    const timeIdx = header.findIndex((h) => h.includes('work time') || h === 'time' || h.includes('time'));
    const spmIdx = header.findIndex((h) => h.includes('stroke') || h.includes('spm'));
    const hrIdx = header.findIndex((h) => h.includes('heart') || h.includes('hr'));
    const calIdx = header.findIndex((h) => h.includes('cal'));
    let added = 0;
    const neededBaseline = !evaluateAdaptivePace(state.workouts).referencePaceSec500;
    for (const line of lines.slice(1)) {
      const cols = line.split(',').map((c) => c.replace(/"/g, '').trim());
      const dist = Math.round(parseFloat(cols[distIdx])) || 0;
      if (dist <= 0) continue;
      const durSec = parseTimeToSeconds(cols[timeIdx]) || 1080;
      const pace = (durSec / dist) * 500;
      const watts = RowingMath.paceToWatts(pace);
      const cals = parseInt(cols[calIdx], 10) || RowingMath.estimateCalories(watts, durSec);
      const isBm = neededBaseline && added === 0;
      const entry = {
        id: `csv_${Date.now()}_${added}`,
        timestamp: Date.now() - added * 86400000,
        source: 'CSV_IMPORT',
        title: isBm ? 'W1 • 12-Min Baseline Benchmark (USB)' : 'Concept2 CSV Import',
        workoutType: isBm ? 'BENCHMARK' : 'STEADY_STATE',
        durationSeconds: durSec,
        distanceMeters: dist,
        avgPaceSec500: pace,
        avgWatts: watts,
        avgStrokeRate: Math.round(parseFloat(cols[spmIdx])) || 20,
        avgHeartRate: parseInt(cols[hrIdx], 10) || null,
        calories: cals,
        rpe: 6,
        weightKgAtTime: state.profile.currentWeightKg,
        splits: []
      };
      const an = analyzeWorkout(entry, state.workouts, state.profile);
      entry.microWins = an.microWins;
      entry.coachSummary = an.coachSummary;
      state.workouts.unshift(entry);
      if (isBm) {
        state.plan = generateTwelveWeekPlan(state.profile, pace);
        if (state.plan[0]) state.plan[0].completedWorkoutId = entry.id;
      }
      added++;
    }
    saveState();
    showToast(`Imported ${added} workouts from ErgData CSV!`);
    render();
  } catch (_) {
    showToast('Could not parse CSV file.');
  }
  e.target.value = '';
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

render();
