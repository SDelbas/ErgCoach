// 12-Week Medically Conservative Plan, Two-Way Adaptation, Micro-Wins, Live Coach & Elevate Analytics
import { RowingMath } from './ble.js';

const SAFETY_NOTE =
  'Safety: Keep steady rows conversational. Stop immediately for chest tightness, dizziness, or sharp back pain.';

export function defaultProfile() {
  return {
    name: 'Rower',
    heightCm: 178,
    startingWeightKg: 96.0,
    currentWeightKg: 96.0,
    targetWorkoutsPerWeek: 3,
    preferredDurationMinutes: 20,
    preferredDaysCsv: 'MON,WED,SAT',
    voiceCoachEnabled: true,
    lastBackupIso: null
  };
}

export function findBaselinePace(history) {
  const real = history.filter((w) => w.source !== 'PM5_SIM' && w.avgPaceSec500 > 60);
  const bm = real.find((w) => w.workoutType === 'BENCHMARK');
  return bm ? bm.avgPaceSec500 : null;
}

export function evaluateAdaptivePace(history) {
  const initial = findBaselinePace(history);
  if (!initial) {
    return {
      referencePaceSec500: null,
      adaptationSummary: 'Complete Session 1 Benchmark to calibrate your personal target splits.',
      direction: 'CALIBRATING'
    };
  }
  const recentSteady = history
    .filter((w) => w.source !== 'PM5_SIM' && w.avgPaceSec500 > 60 && w.workoutType !== 'INTERVALS')
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 3);

  if (recentSteady.length < 2) {
    return {
      referencePaceSec500: initial,
      adaptationSummary: `Calibrated to ${RowingMath.formatPace(initial)}/500m baseline. Adapts automatically as you log rows.`,
      direction: 'STEADY'
    };
  }

  const avgPace = recentSteady.reduce((s, w) => s + w.avgPaceSec500, 0) / recentSteady.length;
  const avgRpe = recentSteady.reduce((s, w) => s + (w.rpe || 6), 0) / recentSteady.length;
  const delta = initial - avgPace;

  if (delta >= 2.0 && avgRpe <= 6.5) {
    const upgraded = Math.max(95, initial - delta * 0.75);
    return {
      referencePaceSec500: upgraded,
      adaptationSummary: `Progressing ahead of schedule! Upgraded steady target to ${RowingMath.formatPace(upgraded)}/500m.`,
      direction: 'FASTER'
    };
  }
  if (delta <= -3.0 || avgRpe >= 8.0) {
    const eased = Math.min(210, initial + 2.5);
    return {
      referencePaceSec500: eased,
      adaptationSummary: `Fatigue detected — eased steady target to ${RowingMath.formatPace(eased)}/500m to stay in Zone 2.`,
      direction: 'EASIER'
    };
  }
  return {
    referencePaceSec500: initial,
    adaptationSummary: `On target (${RowingMath.formatPace(initial)}/500m steady). Progression holding steady.`,
    direction: 'STEADY'
  };
}

export function extendWorkout(workout, extraMin) {
  if (!extraMin || extraMin <= 0) return workout;
  const blocks = workout.blocks.map((b) => ({ ...b }));
  let mainIdx = Math.floor(blocks.length / 2);
  let maxDur = -1;
  for (let i = 1; i < blocks.length - 1; i++) {
    if (blocks[i].durationSeconds > maxDur) {
      maxDur = blocks[i].durationSeconds;
      mainIdx = i;
    }
  }
  if (blocks[mainIdx]) {
    blocks[mainIdx].durationSeconds += extraMin * 60;
    blocks[mainIdx].name = `${blocks[mainIdx].name} (+${extraMin}m)`;
  }
  return {
    ...workout,
    targetDurationMinutes: workout.targetDurationMinutes + extraMin,
    subtitle: `${workout.subtitle} • +${extraMin}m extended`,
    blocks
  };
}

function buildBaseline(id, dateStr) {
  return {
    id,
    weekNumber: 1,
    dateStr,
    title: 'W1 • 12-Min Baseline Benchmark',
    subtitle: '18 min • Conversational Zone 2 calibration',
    workoutType: 'BENCHMARK',
    targetDurationMinutes: 18,
    targetSpmMin: 20,
    targetSpmMax: 22,
    completedWorkoutId: null,
    blocks: [
      { name: 'Warm-Up & Drag Check', durationSeconds: 180, targetSpmMin: 18, targetSpmMax: 20, effortHint: 'Easy (RPE 4)', coachCue: 'Verify 115–125 Drag Factor (damper ~4–5).' },
      { name: '12-Min Baseline', durationSeconds: 720, targetSpmMin: 20, targetSpmMax: 22, effortHint: 'Zone 2 (RPE 5–6)', coachCue: 'Steady, conversational pace — no sprinting.' },
      { name: 'Cool-Down', durationSeconds: 180, targetSpmMin: 16, targetSpmMax: 18, effortHint: 'Light (RPE 3)', coachCue: 'Gradual paddle to lower heart rate.' }
    ]
  };
}

export function generateTwelveWeekPlan(profile, refPace = null) {
  const daysPerWeek = Math.min(4, Math.max(2, profile.targetWorkoutsPerWeek || 3));
  const dayOffsets = daysPerWeek === 2 ? [1, 5] : daysPerWeek === 4 ? [0, 2, 4, 6] : [0, 2, 5];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const steadyHint = refPace ? `~${RowingMath.formatPace(refPace)}/500m` : 'Zone 2 (RPE 5–6)';
  const intervalHint = refPace ? `~${RowingMath.formatPace(Math.max(95, refPace - 4))}/500m` : 'Brisk (RPE 6–7)';

  const plan = [];
  let seq = 1;

  for (let week = 1; week <= 12; week++) {
    dayOffsets.forEach((off, idx) => {
      const d = new Date(today.getTime() + ((week - 1) * 7 + off) * 86400000);
      const dateStr = d.toISOString().slice(0, 10);
      const id = `plan_${seq++}`;

      if (idx === 3) {
        plan.push({
          id, weekNumber: week, dateStr,
          title: `W${week} • Optional 20m Zone 2`,
          subtitle: `20 min easy aerobic volume (${steadyHint})`,
          workoutType: 'STEADY_STATE',
          targetDurationMinutes: 26, targetSpmMin: 18, targetSpmMax: 20, completedWorkoutId: null,
          blocks: [
            { name: 'Warm-Up', durationSeconds: 180, targetSpmMin: 18, targetSpmMax: 20, effortHint: 'Light', coachCue: 'Loosen up.' },
            { name: 'Easy Zone 2', durationSeconds: 1200, targetSpmMin: 18, targetSpmMax: 20, effortHint: steadyHint, coachCue: 'Relaxed aerobic volume.' },
            { name: 'Cool-Down', durationSeconds: 180, targetSpmMin: 16, targetSpmMax: 18, effortHint: 'Easy', coachCue: 'Smooth finish.' }
          ]
        });
        return;
      }

      if (week === 1) {
        if (idx === 0) { plan.push(buildBaseline(id, dateStr)); return; }
        if (idx === 1) {
          plan.push({
            id, weekNumber: 1, dateStr,
            title: 'W1 • 2 × 8m Zone 2',
            subtitle: '2 × 8 min steady / 2 min posture reset',
            workoutType: 'TECHNIQUE',
            targetDurationMinutes: 24, targetSpmMin: 19, targetSpmMax: 21, completedWorkoutId: null,
            blocks: [
              { name: 'Warm-Up', durationSeconds: 180, targetSpmMin: 18, targetSpmMax: 20, effortHint: 'Light', coachCue: 'Smooth catch.' },
              { name: 'Steady 8m #1', durationSeconds: 480, targetSpmMin: 19, targetSpmMax: 21, effortHint: steadyHint, coachCue: 'Relaxed shoulders, strong legs.' },
              { name: 'Reset 2m', durationSeconds: 120, targetSpmMin: 0, targetSpmMax: 16, effortHint: 'Rest', coachCue: 'Stretch & hydrate.' },
              { name: 'Steady 8m #2', durationSeconds: 480, targetSpmMin: 19, targetSpmMax: 21, effortHint: steadyHint, coachCue: 'Match Block 1 rhythm.' },
              { name: 'Cool-Down', durationSeconds: 180, targetSpmMin: 16, targetSpmMax: 18, effortHint: 'Easy', coachCue: 'Lower HR.' }
            ]
          });
          return;
        }
        plan.push({
          id, weekNumber: 1, dateStr,
          title: 'W1 • 18m Steady Zone 2',
          subtitle: `18 min continuous aerobic base (${steadyHint})`,
          workoutType: 'STEADY_STATE',
          targetDurationMinutes: 24, targetSpmMin: 20, targetSpmMax: 22, completedWorkoutId: null,
          blocks: [
            { name: 'Warm-Up', durationSeconds: 180, targetSpmMin: 18, targetSpmMax: 20, effortHint: 'Light', coachCue: 'Find smooth catch.' },
            { name: '18m Zone 2', durationSeconds: 1080, targetSpmMin: 20, targetSpmMax: 22, effortHint: steadyHint, coachCue: 'Even conversational pace.' },
            { name: 'Cool-Down', durationSeconds: 180, targetSpmMin: 16, targetSpmMax: 18, effortHint: 'Easy', coachCue: 'Smooth finish.' }
          ]
        });
        return;
      }

      if (week === 2) {
        if (idx === 0) {
          plan.push({
            id, weekNumber: 2, dateStr,
            title: 'W2 • 20m Steady Zone 2',
            subtitle: `20 min continuous aerobic base (${steadyHint})`,
            workoutType: 'STEADY_STATE',
            targetDurationMinutes: 26, targetSpmMin: 20, targetSpmMax: 22, completedWorkoutId: null,
            blocks: [
              { name: 'Warm-Up', durationSeconds: 180, targetSpmMin: 18, targetSpmMax: 20, effortHint: 'Light', coachCue: 'Loosen hips & shoulders.' },
              { name: '20m Zone 2', durationSeconds: 1200, targetSpmMin: 20, targetSpmMax: 22, effortHint: steadyHint, coachCue: 'Hold steady conversational pace.' },
              { name: 'Cool-Down', durationSeconds: 180, targetSpmMin: 16, targetSpmMax: 18, effortHint: 'Easy', coachCue: 'Bring HR down.' }
            ]
          });
          return;
        }
        if (idx === 1) {
          plan.push({
            id, weekNumber: 2, dateStr,
            title: 'W2 • 2 × 10m Cadence',
            subtitle: '2 × 10 min Zone 2 (20 / 22 spm) / 2m rest',
            workoutType: 'TECHNIQUE',
            targetDurationMinutes: 28, targetSpmMin: 20, targetSpmMax: 22, completedWorkoutId: null,
            blocks: [
              { name: 'Warm-Up', durationSeconds: 180, targetSpmMin: 18, targetSpmMax: 20, effortHint: 'Light', coachCue: 'Find rhythm.' },
              { name: '10m @ 20 spm', durationSeconds: 600, targetSpmMin: 19, targetSpmMax: 21, effortHint: steadyHint, coachCue: 'Patient slide, strong drive.' },
              { name: 'Reset 2m', durationSeconds: 120, targetSpmMin: 0, targetSpmMax: 16, effortHint: 'Rest', coachCue: 'Shake out forearms.' },
              { name: '10m @ 22 spm', durationSeconds: 600, targetSpmMin: 21, targetSpmMax: 23, effortHint: steadyHint, coachCue: 'Livelier cadence, conversational.' },
              { name: 'Cool-Down', durationSeconds: 180, targetSpmMin: 16, targetSpmMax: 18, effortHint: 'Easy', coachCue: 'Smooth finish.' }
            ]
          });
          return;
        }
        const estSec = Math.round((5000 / 500) * (refPace || 145));
        plan.push({
          id, weekNumber: 2, dateStr,
          title: 'W2 • 5,000m Steady',
          subtitle: `5,000m Zone 2 (${steadyHint})`,
          workoutType: 'STEADY_STATE',
          targetDurationMinutes: Math.round((estSec + 360) / 60), targetSpmMin: 20, targetSpmMax: 22, completedWorkoutId: null,
          blocks: [
            { name: 'Warm-Up', durationSeconds: 180, targetSpmMin: 18, targetSpmMax: 20, effortHint: 'Light', coachCue: 'Smooth posture.' },
            { name: '5,000m Steady', durationSeconds: estSec, targetSpmMin: 20, targetSpmMax: 22, effortHint: steadyHint, coachCue: 'First 5k milestone — stay calm.' },
            { name: 'Cool-Down', durationSeconds: 180, targetSpmMin: 16, targetSpmMax: 18, effortHint: 'Easy', coachCue: 'Lower heart rate.' }
          ]
        });
        return;
      }

      // Benchmark Check-Ins on Weeks 4, 8, 12
      if ((week === 4 || week === 8 || week === 12) && idx === 2) {
        const bm = buildBaseline(id, dateStr);
        bm.weekNumber = week;
        bm.title = `W${week} • Progress Check-In`;
        bm.subtitle = '18 min • 12-min Zone 2 Benchmark Re-Test';
        plan.push(bm);
        return;
      }

      // Weeks 3-12: Pete Plan rotating intervals + progressive steady distance
      if (idx === 1) {
        const cycle = (week - 3) % 4;
        const spec = [
          { title: `W${week} • 6 × 500m`, sub: '6 × 500m / 2m rest', reps: 6, repSec: 140, restSec: 120 },
          { title: `W${week} • 4 × 750m`, sub: '4 × 750m / 2m rest', reps: 4, repSec: 210, restSec: 120 },
          { title: `W${week} • 3 × 1,000m`, sub: '3 × 1,000m / 3m rest', reps: 3, repSec: 280, restSec: 180 },
          { title: `W${week} • 2 × 2,000m`, sub: '2 × 2,000m / 4m rest', reps: 2, repSec: 560, restSec: 240 }
        ][cycle];
        const blocks = [{ name: 'Warm-Up', durationSeconds: 180, targetSpmMin: 18, targetSpmMax: 20, effortHint: 'Light', coachCue: 'Prepare legs.' }];
        for (let r = 0; r < spec.reps; r++) {
          blocks.push({ name: `Rep ${r + 1}/${spec.reps}`, durationSeconds: spec.repSec, targetSpmMin: 22, targetSpmMax: 24, effortHint: intervalHint, coachCue: `Controlled split (${intervalHint}).` });
          if (r < spec.reps - 1) blocks.push({ name: 'Rest', durationSeconds: spec.restSec, targetSpmMin: 0, targetSpmMax: 16, effortHint: 'Full rest', coachCue: 'Let HR drop.' });
        }
        blocks.push({ name: 'Cool-Down', durationSeconds: 180, targetSpmMin: 16, targetSpmMax: 18, effortHint: 'Easy', coachCue: 'Clear legs.' });
        const totalMin = Math.round(blocks.reduce((s, b) => s + b.durationSeconds, 0) / 60);
        plan.push({ id, weekNumber: week, dateStr, title: spec.title, subtitle: spec.sub, workoutType: 'INTERVALS', targetDurationMinutes: totalMin, targetSpmMin: 22, targetSpmMax: 24, completedWorkoutId: null, blocks });
      } else {
        const meters = Math.min(idx === 0 ? 9500 : 10000, (idx === 0 ? 5000 : 5500) + (week - 2) * 500);
        const estSec = Math.round((meters / 500) * (refPace || 145));
        plan.push({
          id, weekNumber: week, dateStr,
          title: `W${week} • ${meters.toLocaleString()}m Steady`,
          subtitle: `${meters.toLocaleString()}m Zone 2 (${steadyHint})`,
          workoutType: 'STEADY_STATE',
          targetDurationMinutes: Math.round((estSec + 360) / 60), targetSpmMin: 20, targetSpmMax: 22, completedWorkoutId: null,
          blocks: [
            { name: 'Warm-Up', durationSeconds: 180, targetSpmMin: 18, targetSpmMax: 20, effortHint: 'Light', coachCue: 'Smooth posture.' },
            { name: `${meters}m Steady`, durationSeconds: estSec, targetSpmMin: 20, targetSpmMax: 22, effortHint: steadyHint, coachCue: 'Even Zone 2 pacing.' },
            { name: 'Cool-Down', durationSeconds: 180, targetSpmMin: 16, targetSpmMax: 18, effortHint: 'Easy', coachCue: 'Lower HR.' }
          ]
        });
      }
    });
  }
  return plan;
}

export function recommendNextWorkout(history, plan, profile) {
  const adaptive = evaluateAdaptivePace(history);
  const refPace = adaptive.referencePaceSec500;
  const realHistory = history.filter((w) => w.source !== 'PM5_SIM').sort((a, b) => b.timestamp - a.timestamp);

  if (!refPace) {
    const bm = plan.find((p) => p.workoutType === 'BENCHMARK' && !p.completedWorkoutId) || buildBaseline('plan_1', new Date().toISOString().slice(0, 10));
    return {
      workout: bm,
      conciseGoal: '3m warm-up → 12m conversational Zone 2 (20–22 spm, RPE 5–6) → 3m cool-down.',
      conciseWhy: 'Measures your true starting split, watts, and HR efficiency so Weeks 1–12 calibrate to you.',
      conciseBriefing: 'Don’t race the monitor — finish feeling like you could comfortably row 5 more minutes.',
      safetyNote: SAFETY_NOTE,
      adaptationSummary: adaptive.adaptationSummary,
      isAdaptiveAdjustment: false,
      awaitingBaselineBenchmark: true
    };
  }

  const next = plan.find((p) => !p.completedWorkoutId) || plan[plan.length - 1];
  const last = realHistory[0];
  if (last) {
    const daysSince = Math.floor((Date.now() - last.timestamp) / 86400000);
    if (daysSince >= 5) {
      const target = RowingMath.formatPace(refPace + 2);
      return {
        workout: {
          ...next,
          title: '15-Min Aerobic Re-Entry',
          subtitle: `Low-stress return after ${daysSince} days off`,
          workoutType: 'RECOVERY',
          targetDurationMinutes: 15,
          blocks: [
            { name: 'Warm-Up', durationSeconds: 180, targetSpmMin: 18, targetSpmMax: 20, effortHint: 'Light', coachCue: 'Smooth catch.' },
            { name: 'Zone 2 Re-Entry', durationSeconds: 600, targetSpmMin: 19, targetSpmMax: 21, effortHint: `~${target}/500m`, coachCue: 'Relaxed rhythm.' },
            { name: 'Cool-Down', durationSeconds: 120, targetSpmMin: 16, targetSpmMax: 18, effortHint: 'Easy', coachCue: 'Lower HR.' }
          ]
        },
        conciseGoal: `3m warm-up → 10m easy Zone 2 (~${target}/500m) → 2m cool-down.`,
        conciseWhy: `Safely re-engages your aerobic engine after ${daysSince} days away without soreness.`,
        conciseBriefing: 'Keep it smooth and walk away feeling fresher than when you started.',
        safetyNote: SAFETY_NOTE,
        adaptationSummary: `Adapted for ${daysSince}-day gap (low-stress re-entry).`,
        isAdaptiveAdjustment: true,
        awaitingBaselineBenchmark: false
      };
    }
    if (last.rpe >= 8 && daysSince <= 2) {
      const target = RowingMath.formatPace(refPace + 4);
      return {
        workout: {
          ...next,
          title: '18-Min Recovery Flush',
          subtitle: `Active recovery after RPE ${last.rpe}/10`,
          workoutType: 'RECOVERY',
          targetDurationMinutes: 18,
          blocks: [
            { name: 'Warm-Up', durationSeconds: 180, targetSpmMin: 18, targetSpmMax: 19, effortHint: 'Very light', coachCue: 'Loose legs.' },
            { name: 'Zone 2 Recovery', durationSeconds: 720, targetSpmMin: 18, targetSpmMax: 20, effortHint: `~${target}/500m`, coachCue: 'Long recovery.' },
            { name: 'Cool-Down', durationSeconds: 180, targetSpmMin: 16, targetSpmMax: 18, effortHint: 'Easy', coachCue: 'Settle HR.' }
          ]
        },
        conciseGoal: `3m warm-up → 12m easy Zone 2 (~${target}/500m) → 3m cool-down.`,
        conciseWhy: `Absorbs your RPE ${last.rpe}/10 session so tissues adapt without lower-back strain.`,
        conciseBriefing: 'Disciplined easy days build big aerobic engines — hold back slightly today.',
        safetyNote: SAFETY_NOTE,
        adaptationSummary: `Adapted for high fatigue (RPE ${last.rpe}/10).`,
        isAdaptiveAdjustment: true,
        awaitingBaselineBenchmark: false
      };
    }
  }

  const steadyStr = RowingMath.formatPace(refPace);
  const intStr = RowingMath.formatPace(Math.max(95, refPace - 4));
  const isInt = next.workoutType === 'INTERVALS';
  return {
    workout: next,
    conciseGoal: isInt
      ? `3m warm-up → ${next.subtitle} (~${intStr}/500m, full rest) → 3m cool-down.`
      : `3m warm-up → ${next.subtitle} (~${steadyStr}/500m) → 3m cool-down.`,
    conciseWhy: isInt
      ? 'Builds aerobic power and stroke efficiency with full heart-rate recovery between reps.'
      : 'Core Zone 2 endurance builder — lowers heart rate at pace and improves fat metabolism.',
    conciseBriefing: isInt
      ? 'Stay disciplined on early reps; lift gently only on the final rep if form stays crisp.'
      : 'Lock into an unhurried, metronomic rhythm and let the flywheel glide.',
    safetyNote: SAFETY_NOTE,
    adaptationSummary: adaptive.adaptationSummary,
    isAdaptiveAdjustment: adaptive.direction !== 'STEADY',
    awaitingBaselineBenchmark: false
  };
}

export function analyzeWorkout(current, priorWorkouts, profile) {
  const wins = [];
  const sorted = [...priorWorkouts].sort((a, b) => b.timestamp - a.timestamp);
  const totalRows = sorted.length + 1;

  if (totalRows === 1) {
    wins.push({ badge: 'BENCHMARK SET', title: 'Baseline established!', detail: `You logged ${current.distanceMeters}m and ${current.calories} kcal — every future row now has a real benchmark.` });
  } else if ([3, 5, 10, 15, 25, 50].includes(totalRows)) {
    wins.push({ badge: 'MILESTONE', title: `Session #${totalRows} complete!`, detail: 'Consistency beats hero workouts every time.' });
  }

  const splits = current.splits || [];
  if (splits.length >= 4) {
    const mid = Math.floor(splits.length / 2);
    const first = splits.slice(0, mid).reduce((s, p) => s + p.paceSec500, 0) / mid;
    const second = splits.slice(mid).reduce((s, p) => s + p.paceSec500, 0) / (splits.length - mid);
    const delta = first - second;
    if (delta >= 0.5) {
      wins.push({ badge: 'STRONG FINISH', title: `Negative split by ${delta.toFixed(1)}s/500m`, detail: `Finished faster (${RowingMath.formatPace(second)}) than you started (${RowingMath.formatPace(first)}).` });
    } else if (Math.abs(delta) < 1.5) {
      wins.push({ badge: 'METRONOME', title: 'Rock-steady pacing', detail: `First and second half stayed within ${Math.abs(delta).toFixed(1)}s/500m.` });
    }
  }

  if (current.avgHeartRate && current.avgHeartRate > 60 && current.avgWatts > 0) {
    const curEff = current.avgWatts / current.avgHeartRate;
    const prevHr = sorted.filter((w) => w.avgHeartRate > 60 && w.avgWatts > 0).slice(0, 3);
    if (prevHr.length > 0) {
      const prevEff = prevHr.reduce((s, w) => s + w.avgWatts / w.avgHeartRate, 0) / prevHr.length;
      if (curEff > prevEff * 1.015) {
        const pct = ((curEff - prevEff) / prevEff) * 100;
        wins.push({ badge: 'ENGINE UPGRADE', title: `+${pct.toFixed(1)}% aerobic efficiency`, detail: `${curEff.toFixed(2)} W/BPM (up from ${prevEff.toFixed(2)}). Your heart is doing more work per beat.` });
      }
    }
  }

  if (sorted.length > 0) {
    const maxDist = Math.max(...sorted.map((w) => w.distanceMeters));
    if (current.distanceMeters > maxDist) {
      wins.push({ badge: 'NEW BEST', title: `Longest row yet (${current.distanceMeters}m)`, detail: `Beat your previous best by ${current.distanceMeters - maxDist}m.` });
    }
  }

  if (current.rpe >= 5 && current.rpe <= 7 && wins.length < 3) {
    wins.push({ badge: 'SMART PACING', title: `Sustainable effort (RPE ${current.rpe}/10)`, detail: 'Leaving a little reserve accelerates recovery and keeps momentum high.' });
  }
  if (wins.length === 0) {
    wins.push({ badge: 'BANKED', title: `${current.distanceMeters}m & ${current.calories} kcal logged`, detail: 'Every steady session compounds your aerobic base.' });
  }

  const totalMeters = sorted.reduce((s, w) => s + w.distanceMeters, 0) + current.distanceMeters;
  const coachSummary = `Solid session, ${profile.name}. You logged ${current.distanceMeters}m (${RowingMath.formatDuration(current.durationSeconds)}) and ${current.calories} kcal at ${RowingMath.formatPace(current.avgPaceSec500)}/500m. Cumulative total: ${totalMeters.toLocaleString()}m.`;
  const nextFocusTip = current.rpe >= 8
    ? `Rated RPE ${current.rpe}/10 — take an easy Zone 2 recovery row next so your body absorbs the work.`
    : 'Keep stacking controlled, repeatable strokes — your Fitness curve is climbing.';

  return { microWins: wins.slice(0, 4), coachSummary, nextFocusTip };
}

export function computeRss(w) {
  const hours = Math.max(60, w.durationSeconds || 60) / 3600;
  let inf = 0.7;
  if (w.avgHeartRate && w.avgHeartRate >= 70) inf = Math.min(1.15, Math.max(0.45, w.avgHeartRate / 162));
  else if (w.avgWatts > 30) inf = Math.min(1.15, Math.max(0.45, Math.sqrt(w.avgWatts / 175)));
  else inf = Math.min(1.1, Math.max(0.45, 0.4 + (w.rpe || 6) * 0.055));
  return Math.max(3, hours * inf * inf * 100);
}

export function buildAnalytics(workouts) {
  const dayMs = 86400000;
  const todayDay = Math.floor(Date.now() / dayMs);
  const stressByDay = {};
  workouts.forEach((w) => {
    const d = Math.floor(w.timestamp / dayMs);
    stressByDay[d] = (stressByDay[d] || 0) + computeRss(w);
  });

  const keys = Object.keys(stressByDay).map(Number);
  const startDay = Math.min(todayDay - 34, keys.length ? Math.min(...keys) : todayDay - 34);
  const ctlDecay = Math.exp(-1 / 42);
  const atlDecay = Math.exp(-1 / 7);
  let fitness = 0, fatigue = 0;
  const pts = [];

  for (let d = startDay; d <= todayDay; d++) {
    const stress = stressByDay[d] || 0;
    const form = fitness - fatigue;
    fitness = fitness * ctlDecay + stress * (1 - ctlDecay);
    fatigue = fatigue * atlDecay + stress * (1 - atlDecay);
    pts.push({ day: d, fitness, fatigue, form });
  }

  const windowPts = pts.slice(-35);
  const latest = windowPts[windowPts.length - 1] || { fitness: 0, fatigue: 0, form: 0 };
  const curForm = latest.fitness - latest.fatigue;
  let stress7d = 0;
  for (let d = todayDay - 6; d <= todayDay; d++) stress7d += stressByDay[d] || 0;

  const zoneMins = [0, 0, 0, 0, 0];
  workouts.forEach((w) => {
    let z = 2;
    if (w.avgHeartRate >= 60) {
      z = w.avgHeartRate < 120 ? 1 : w.avgHeartRate < 138 ? 2 : w.avgHeartRate < 154 ? 3 : w.avgHeartRate < 168 ? 4 : 5;
    } else {
      z = w.rpe <= 4 ? 1 : w.rpe <= 6 ? 2 : w.rpe === 7 ? 3 : w.rpe === 8 ? 4 : 5;
    }
    zoneMins[z - 1] += Math.max(1, Math.round((w.durationSeconds || 60) / 60));
  });
  const totalZoneMin = Math.max(1, zoneMins.reduce((a, b) => a + b, 0));
  const labels = ['Z1 Recovery', 'Z2 Aerobic Base', 'Z3 Tempo', 'Z4 Threshold', 'Z5 Peak'];
  const zones = zoneMins.map((m, i) => ({ label: labels[i], minutes: m, frac: m / totalZoneMin }));

  let formStatus = { title: 'Rebuilding Your Base', sub: 'Log 2–3 rows to watch your Fitness (CTL) curve climb.', color: 'amber' };
  if (workouts.length >= 2) {
    if (curForm >= 4) formStatus = { title: 'Fresh & Ready', sub: 'Low fatigue — great day for a steady row or progression.', color: 'sky' };
    else if (curForm >= -12) formStatus = { title: 'Optimal Training Zone', sub: 'Sweet spot — building aerobic fitness steadily without burnout.', color: 'teal' };
    else formStatus = { title: 'Watch Recovery', sub: 'Recent load is elevated — keep your next row easy Zone 2.', color: 'coral' };
  }

  return {
    fitness: latest.fitness,
    fatigue: latest.fatigue,
    form: curForm,
    stress7d: Math.round(stress7d),
    formStatus,
    pmc: windowPts,
    zones
  };
}

export function buildIcsDownload(workout) {
  const dt = (workout.dateStr || new Date().toISOString().slice(0, 10)).replace(/-/g, '');
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ErgCoach//PWA//EN',
    'BEGIN:VEVENT',
    `DTSTART:${dt}T190000`,
    `DTEND:${dt}T193000`,
    `SUMMARY:ErgCoach: ${workout.title}`,
    `DESCRIPTION:${workout.subtitle} (Target ${workout.targetSpmMin}-${workout.targetSpmMax} spm)`,
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');
  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `ergcoach-${dt}.ics`;
  a.click();
}

function playToneSequence(notes) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    let t = ctx.currentTime;
    notes.forEach(([freq, dur, gainVal]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(gainVal, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur);
      t += dur + 0.04;
    });
  } catch (_) {}
}

export function playCueChime() {
  playToneSequence([[880, 0.14, 0.55], [1175, 0.22, 0.65]]);
}

export function playFinishFanfare() {
  playToneSequence([[587, 0.16, 0.6], [880, 0.16, 0.65], [1175, 0.35, 0.75]]);
}

export function speakCoach(text, enabled, isFinish = false) {
  if (!enabled) return;
  if (isFinish) playFinishFanfare();
  else playCueChime();
  if (!('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.volume = 1.0;
    u.rate = 0.92;
    u.pitch = 1.02;
    const voices = window.speechSynthesis.getVoices?.() || [];
    const preferred = voices.find((v) => /en[-_]US/i.test(v.lang) && /google/i.test(v.name))
      || voices.find((v) => /^en/i.test(v.lang));
    if (preferred) u.voice = preferred;
    setTimeout(() => {
      try { window.speechSynthesis.speak(u); } catch (_) {}
    }, isFinish ? 550 : 320);
  } catch (_) {}
}

export function parseTimeToSeconds(raw) {
  if (!raw) return 0;
  const clean = String(raw).trim().replace(/"/g, '');
  if (!clean) return 0;
  if (/^\d+(\.\d+)?$/.test(clean)) return Math.round(parseFloat(clean));
  const parts = clean.split(':').map((p) => parseFloat(p));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return Math.round(parts[0] * 60 + parts[1]);
  if (parts.length === 3) return Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  return 0;
}

export function classifyHrZone(hr) {
  if (!hr || hr < 50) return null;
  if (hr < 120) return { label: 'Z1 Easy', cls: 'sky' };
  if (hr < 138) return { label: 'Z2 Aerobic ✓', cls: 'teal' };
  if (hr < 154) return { label: 'Z3 Tempo', cls: 'amber' };
  if (hr < 168) return { label: 'Z4 Hard', cls: 'coral' };
  return { label: 'Z5 Peak', cls: 'coral' };
}
