'use strict';
/* =====================================================================
 * NutriLens AI — pure domain logic (BMR/TDEE/macros, goals, meals, targets)
 * ===================================================================== */

/* ── 5. Domain logic (pure) ─────────────────────────────────────────── */

/** Energy per gram (Atwater factors). */
const KCAL_PER_G = { p: 4, c: 4, f: 9 };
const KCAL_PER_KG = 7700;
const BMI_ADJ_THRESHOLD = 27.5;
const BMI_IBW_REF = 24;
const BMI_UNDERWEIGHT = 18.5;
const FAT_FLOOR_MIN_G = 35;
const FAT_FLOOR_G_KG = 0.6;
const LBM_REF_DIVISOR = 0.80;

/** Body Mass Index (kg / m^2). Pure. */
const computeBmi = (weight, height) => (height > 0 ? weight / ((height / 100) ** 2) : 0);

/** Validates optional body fat percentage (5-60%); returns rounded number or null. Pure. */
function validBodyFatPct(v) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = num(v, NaN);
  return Number.isFinite(n) && n >= CALC_OPT_BOUNDS.bodyFatPct.min && n <= CALC_OPT_BOUNDS.bodyFatPct.max ? round1(n) : null;
}

/** Resolves BMR formula (Katch-McArdle when body fat % is known, else Mifflin-St Jeor) and protein reference weight. */
function computeBodyBasis(s) {
  const bmi = round1(computeBmi(s.weight, s.height));
  const bf = validBodyFatPct(s.bodyFatPct);
  if (bf !== null) {
    const rawLbm = s.weight * (1 - bf / 100);
    const bmr = 370 + 21.6 * rawLbm;
    const proteinRefWeight = round1(Math.min(s.weight, rawLbm / LBM_REF_DIVISOR));
    return { bmi, lbm: round1(rawLbm), bmr, bmrMethod: 'katch', proteinRefWeight, proteinBasis: 'lbm' };
  }
  const bmr = 10 * s.weight + 6.25 * s.height - 5 * s.age + (s.gender === 'female' ? -161 : 5);
  if (bmi > BMI_ADJ_THRESHOLD) {
    const ibw = BMI_IBW_REF * ((s.height / 100) ** 2);
    const adjWeight = ibw + 0.25 * (s.weight - ibw);
    return { bmi, lbm: null, bmr, bmrMethod: 'mifflin', proteinRefWeight: round1(Math.min(s.weight, adjWeight)), proteinBasis: 'adj' };
  }
  return { bmi, lbm: null, bmr, bmrMethod: 'mifflin', proteinRefWeight: round1(s.weight), proteinBasis: 'bw' };
}

/** Validates optional adaptive TDEE (800–6000 kcal); returns rounded integer or null. Pure. */
function validAdaptiveTdee(v) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = num(v, NaN);
  return Number.isFinite(n) && n >= ADAPTIVE_TDEE_BOUNDS.min && n <= ADAPTIVE_TDEE_BOUNDS.max ? Math.round(n) : null;
}

/**
 * Katch-McArdle (when body fat % is provided) or Mifflin-St Jeor BMR → TDEE → deficit target,
 * then protein by reference weight (body weight, LBM-scaled, or high-BMI adjusted body weight),
 * fat by share of target calories and carbs as the remainder (or direct custom macros when goalMode is 'custom').
 * Intermediate values are whole numbers so the step-by-step explanation adds up exactly.
 */
function computeMacros(s) {
  const basis = computeBodyBasis(s);
  const formulaTdeeRaw = basis.bmr * s.activity;
  const bmr = Math.round(basis.bmr), formulaTdee = Math.round(formulaTdeeRaw);
  const adaptive = validAdaptiveTdee(s.adaptiveTdee);
  const useAdaptive = adaptive !== null && s.goalMode !== 'custom';
  const tdeeRaw = useAdaptive ? adaptive : formulaTdeeRaw;
  const tdee = useAdaptive ? adaptive : formulaTdee;
  const tdeeSource = useAdaptive ? 'adaptive' : 'formula';
  const fatFloorG = Math.max(FAT_FLOOR_MIN_G, Math.round((basis.proteinRefWeight || s.weight) * FAT_FLOOR_G_KG));
  const custom = s.goalMode === 'custom' && s.customGoals && typeof s.customGoals === 'object' ? s.customGoals : null;
  if (custom) {
    const pG = Math.max(0, Math.round(num(custom.p))), cG = Math.max(0, Math.round(num(custom.c))), fG = Math.max(0, Math.round(num(custom.f)));
    const pKcal = pG * KCAL_PER_G.p, cKcal = cG * KCAL_PER_G.c, fKcal = fG * KCAL_PER_G.f;
    const target = Math.max(0, Math.round(num(custom.cal, pKcal + cKcal + fKcal)));
    const pShare = target > 0 ? Math.round((pKcal / target) * 100) : 0;
    const fShare = target > 0 ? Math.round((fKcal / target) * 100) : 0;
    return {
      bmr, tdee, formulaTdee, tdeeSource, target, bmi: basis.bmi, lbm: basis.lbm, bmrMethod: basis.bmrMethod,
      proteinRefWeight: basis.proteinRefWeight, proteinBasis: basis.proteinBasis,
      fatFloorG, lowFat: fG < fatFloorG, overflow: pKcal + fKcal > target,
      underweightCut: basis.bmi > 0 && basis.bmi < BMI_UNDERWEIGHT && target < tdee,
      p: { g: pG, kcal: pKcal, share: pShare },
      f: { g: fG, kcal: fKcal, share: fShare },
      c: { g: cG, kcal: cKcal, share: Math.max(0, 100 - pShare - fShare) }
    };
  }
  const target = Math.round(tdeeRaw * (1 - s.deficit / 100));
  const pG = Math.round(basis.proteinRefWeight * s.protein_g_kg), pKcal = pG * KCAL_PER_G.p;
  const fKcal = Math.round(target * (s.fat_pct / 100)), fG = Math.round(fKcal / KCAL_PER_G.f);
  const cKcal = Math.max(0, target - pKcal - fKcal);
  const pShare = target > 0 ? Math.round((pKcal / target) * 100) : 0;
  const fShare = target > 0 ? Math.round((fKcal / target) * 100) : 0;
  return {
    bmr, tdee, formulaTdee, tdeeSource, target, bmi: basis.bmi, lbm: basis.lbm, bmrMethod: basis.bmrMethod,
    proteinRefWeight: basis.proteinRefWeight, proteinBasis: basis.proteinBasis,
    fatFloorG, lowFat: fG < fatFloorG, overflow: pKcal + fKcal > target,
    underweightCut: basis.bmi > 0 && basis.bmi < BMI_UNDERWEIGHT && s.deficit > 0,
    p: { g: pG, kcal: pKcal, share: pShare },
    f: { g: fG, kcal: fKcal, share: fShare },
    c: { g: Math.round(cKcal / KCAL_PER_G.c), kcal: cKcal, share: Math.max(0, 100 - pShare - fShare) }
  };
}
/** Expected weekly weight pace (kg/wk and % BW/wk, 7700 kcal/kg) and optional timeline to targetWeight. Pure. */
function computeGoalPace(s, r = computeMacros(s)) {
  const dailyDelta = r.target - r.tdee;
  const weeklyKg = Math.round(((dailyDelta * 7) / KCAL_PER_KG) * 100) / 100;
  const weeklyPct = s.weight > 0 ? Math.round((weeklyKg / s.weight) * 1000) / 10 : 0;
  const rawTw = s.targetWeight;
  const tw = rawTw !== null && rawTw !== undefined && String(rawTw).trim() !== '' ? num(rawTw, NaN) : NaN;
  const targetWeight = Number.isFinite(tw) && tw >= CONFIG.weight.min && tw <= CONFIG.weight.max ? round1(tw) : null;
  if (targetWeight === null) {
    return { dailyDelta, weeklyKg, weeklyPct, targetWeight: null, diffKg: null, weeks: null, reached: false, directionMismatch: false };
  }
  const diffKg = round1(targetWeight - s.weight);
  const reached = Math.abs(diffKg) < 0.1;
  const sameDir = (diffKg < 0 && weeklyKg < -0.01) || (diffKg > 0 && weeklyKg > 0.01);
  const weeks = !reached && sameDir ? Math.max(1, Math.round(Math.abs(diffKg / weeklyKg))) : null;
  return { dailyDelta, weeklyKg, weeklyPct, targetWeight, diffKg, weeks, reached, directionMismatch: !reached && !sameDir };
}
/** "Eat 20% less per day" / "Maintain" / "Eat 10% more" — avoids the double negative of "deficit −10%". */
const deficitText = d => d > 0 ? t('deficitLess', { n: d }) : d < 0 ? t('deficitMore', { n: -d }) : t('deficitKeep');
/** Usual minimum daily intake without medical supervision (female 1,200 / male 1,500 kcal). */
const KCAL_FLOOR = { female: 1200, male: 1500 };
/** Floor below which a target is flagged: the higher of BMR and the usual minimum. */
const lowTargetFloor = (s, r) => Math.max(r.bmr, KCAL_FLOOR[s.gender] ?? KCAL_FLOOR.female);
/** Carbohydrate reference intake (g/day) used for the low-carb note. */
const CARB_MIN_G = 130;
const goalsFromMacros = r => ({ cal: r.target, p: r.p.g, c: r.c.g, f: r.f.g });
/**
 * Goal history: [{ from, cal, p, c, f }] sorted by `from`. The goals of a date are those of the
 * latest entry starting on or before it; dates before the first entry use the first entry
 * (nothing older is known). Returns null for an empty history. Pure.
 */
function goalsOn(history, date) {
  if (!history.length) return null;
  const entry = history.filter(g => g.from <= date).at(-1) || history[0];
  return { cal: entry.cal, p: entry.p, c: entry.c, f: entry.f };
}
/** History with `goals` in force from `from`: replaces a change made the same day, keeps it sorted,
 *  and adds nothing when the non-demo goals in force already match. Pure. */
function withGoalChange(history, goals, from) {
  const others = history.filter(g => g.from !== from);
  const prior = others.filter(g => g.from <= from).at(-1);
  const same = prior && !prior.demo && ['cal', 'p', 'c', 'f'].every(k => prior[k] === goals[k]);
  if (same) return others;
  return [...others, { from, cal: goals.cal, p: goals.p, c: goals.c, f: goals.f }].sort((a, b) => a.from.localeCompare(b.from));
}
/** Applies optional Fri–Sun weekend calorie flexibility while preserving exact 7-day calories and constant daily protein. Pure. */
function goalsForWeekday(baseGoals, dateStr, calcProfile) {
  if (!baseGoals || !calcProfile?.weekendFlex || !DATE_RE.test(dateStr)) return baseGoals;
  const dow = parseDate(dateStr).getDay();
  const isWeekend = dow === 0 || dow === 5 || dow === 6;
  const boost = clamp(Math.round(num(calcProfile.weekendBoostPct, WEEKEND_BOOST_BOUNDS.def)),
    WEEKEND_BOOST_BOUNDS.min, WEEKEND_BOOST_BOUNDS.max);
  const step = Math.round((baseGoals.cal * boost) / 400);
  const dayCal = isWeekend ? baseGoals.cal + 4 * step : Math.max(0, baseGoals.cal - 3 * step);
  const p = baseGoals.p, deltaCal = dayCal - baseGoals.cal;
  const fatFloor = Math.min(baseGoals.f, FAT_FLOOR_MIN_G);
  let f = Math.max(fatFloor, Math.round(baseGoals.f + (deltaCal * 0.25) / KCAL_PER_G.f));
  if (deltaCal < 0 && p * KCAL_PER_G.p + f * KCAL_PER_G.f > dayCal) {
    const maxFitF = Math.floor((dayCal - p * KCAL_PER_G.p) / KCAL_PER_G.f);
    f = maxFitF >= fatFloor ? Math.min(f, maxFitF) : fatFloor;
  }
  const c = Math.max(0, Math.round((dayCal - p * KCAL_PER_G.p - f * KCAL_PER_G.f) / KCAL_PER_G.c));
  return {
    ...baseGoals, cal: dayCal, p, c, f,
    flexTag: isWeekend ? 'weekend' : 'weekday',
    flexDeltaPct: isWeekend ? boost : -Math.round((3 * boost) / 4)
  };
}
/** Demo goals come from the demo profile, so the dashboard and the calculator always agree. */
const DEMO_GOALS = goalsFromMacros(computeMacros(DEMO_CALC));
/** True when protein + fat alone exceed the target, i.e. carbs had to be clamped to 0. */
const macrosExceedTarget = s => computeMacros(s).overflow;

/**
 * Rounding rule used everywhere a number is shown or stored: kcal to integers,
 * macros to 0.1 g per item; totals are sums of the rounded items, rounded to integers.
 * Using one rule keeps the job card, the editors and the saved meal in agreement.
 */
const roundItem = it => ({ ...it, cal: Math.round(num(it.cal)), p: round1(num(it.p)), c: round1(num(it.c)), f: round1(num(it.f)) });
const roundedTotals = items => {
  const s = sumNutrients(items.map(roundItem));
  return { cal: Math.round(s.cal), p: Math.round(s.p), c: Math.round(s.c), f: Math.round(s.f) };
};
/** Sums cal/p/c/f over any list of meals or items. */
const sumNutrients = list => list.reduce((a, x) => ({ cal: a.cal + x.cal, p: a.p + x.p, c: a.c + x.c, f: a.f + x.f }), { cal: 0, p: 0, c: 0, f: 0 });

/** Moving average over a calendar-day window (not "last N entries"), so missed days don't distort it. */
function movingAverage(list, days = 7) {
  return list.map((cur, i) => {
    const from = shiftDate(cur.date, -(days - 1));
    const win = list.slice(0, i + 1).filter(w => w.date >= from);
    return round1(win.reduce((a, w) => a + w.weight, 0) / win.length);
  });
}

/** Calendar-aware continuous-time EWMA weight trend (half-life default 7 days). Pure. */
function ewmaWeightTrend(weights, halfLifeDays = 7) {
  const hl = halfLifeDays > 0 ? halfLifeDays : 7;
  const sorted = (Array.isArray(weights) ? weights : [])
    .filter(w => w && typeof w.date === 'string' && DATE_RE.test(w.date) && Number.isFinite(num(w.weight, NaN)))
    .map(w => ({ date: w.date, weight: num(w.weight) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!sorted.length) return [];
  let trend = sorted[0].weight;
  return sorted.map((cur, i) => {
    if (i > 0) {
      const dt = Math.max(1, daysBetween(sorted[i - 1].date, cur.date));
      const alpha = clamp(1 - Math.pow(0.5, dt / hl), 0.05, 0.85);
      trend = alpha * cur.weight + (1 - alpha) * trend;
    }
    return { date: cur.date, weight: cur.weight, trend: round1(trend) };
  });
}

/** Weekly weight trend rate (kg/wk and % BW/wk) from EWMA trend over ~windowDays (min 5 calendar days). Pure. */
function weightTrendRate(weights, windowDays = 14) {
  const series = ewmaWeightTrend(weights);
  if (series.length < 2) return null;
  const end = series.at(-1), maxSpan = Math.max(28, windowDays);
  const candidates = series.slice(0, -1).map(pt => ({ pt, span: daysBetween(pt.date, end.date) }));
  const inWin = candidates.filter(x => x.span >= 5 && x.span <= windowDays);
  const pick = inWin[0] || candidates.filter(x => x.span >= 5 && x.span <= maxSpan).at(-1);
  if (!pick) return null;
  const start = pick.pt, spanDays = pick.span;
  const rawKg = ((end.trend - start.trend) / spanDays) * 7;
  const kgPerWeek = round1(rawKg) || 0;
  const pctPerWeek = start.trend > 0 ? (round1((rawKg / start.trend) * 100) || 0) : 0;
  return { kgPerWeek, pctPerWeek, spanDays, startTrend: start.trend, endTrend: end.trend, latestTrend: end.trend };
}

/** Compares the latest weigh-in to the best ~`days`-old entry (preferring days..maxAgeDays, then 4..days-1,
 *  else the most recent earlier entry) and returns { delta, days, baseDate, nearWeek } or null. Pure. */
function weightChangeDetail(list, days = 7, maxAgeDays = 14) {
  if (!Array.isArray(list) || list.length < 2) return null;
  const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
  const latest = sorted.at(-1);
  const earlier = sorted.slice(0, -1).filter(w => w.date < latest.date);
  if (!earlier.length) return null;
  const minNear = Math.min(days, 4), maxNear = Math.max(maxAgeDays, days);
  const withAge = earlier.map(w => ({ w, age: daysBetween(w.date, latest.date) }));
  const ideal = withAge.filter(x => x.age >= days && x.age <= maxNear).at(-1);
  const close = !ideal ? withAge.find(x => x.age >= minNear && x.age < days) : null;
  const pick = ideal || close || withAge.at(-1);
  return {
    delta: round1(latest.weight - pick.w.weight),
    days: pick.age,
    baseDate: pick.w.date,
    nearWeek: Math.abs(pick.age - days) <= 3
  };
}

/** Latest weight minus the last entry `days`..`maxAgeDays` days earlier; null when none falls in that window. */
function weightChange(list, days = 7, maxAgeDays = Math.max(days * 2, 14)) {
  const d = weightChangeDetail(list, days, maxAgeDays);
  return d && d.days >= days && d.days <= maxAgeDays ? d.delta : null;
}

/** 7-day rolling intake averages (across logged non-demo days) + current calendar week (Mon–Sun) calorie budget. Pure. */
function weeklySummary(meals, goalsForDate, endDate = todayStr()) {
  const goalAt = typeof goalsForDate === 'function' ? goalsForDate : () => goalsForDate;
  const byDate = new Map();
  for (const m of Array.isArray(meals) ? meals : []) {
    if (!m || m.demo || !DATE_RE.test(m.date)) continue;
    const cur = byDate.get(m.date) || { cal: 0, p: 0, c: 0, f: 0 };
    cur.cal += num(m.cal); cur.p += num(m.p); cur.c += num(m.c); cur.f += num(m.f);
    byDate.set(m.date, cur);
  }
  const rollingDates = Array.from({ length: 7 }, (_, i) => shiftDate(endDate, i - 6));
  const loggedRolling = rollingDates.filter(d => byDate.has(d));
  const daysLogged = loggedRolling.length;
  const avgOf = (list, fn) => (list.length ? Math.round(list.reduce((s, x) => s + fn(x), 0) / list.length) : 0);
  const avgCal = avgOf(loggedRolling, d => byDate.get(d).cal);
  const avgP = avgOf(loggedRolling, d => byDate.get(d).p);
  const avgC = avgOf(loggedRolling, d => byDate.get(d).c);
  const avgF = avgOf(loggedRolling, d => byDate.get(d).f);
  const avgGoalCal = avgOf(daysLogged ? loggedRolling : rollingDates, d => num(goalAt(d)?.cal));

  const dow = parseDate(endDate).getDay();
  const weekStart = shiftDate(endDate, dow === 0 ? -6 : 1 - dow);
  const weekEnd = shiftDate(weekStart, 6);
  const weekDates = Array.from({ length: 7 }, (_, i) => shiftDate(weekStart, i));
  const weekLoggedDates = weekDates.filter(d => d <= endDate && byDate.has(d));
  const weekEatenCal = Math.round(weekLoggedDates.reduce((s, d) => s + byDate.get(d).cal, 0));
  const weekTotalBudget = weekDates.reduce((s, d) => s + Math.round(num(goalAt(d)?.cal)), 0);
  const weekTargetSoFar = weekDates.filter(d => d <= endDate).reduce((s, d) => s + Math.round(num(goalAt(d)?.cal)), 0);
  const weekLoggedTarget = weekLoggedDates.reduce((s, d) => s + Math.round(num(goalAt(d)?.cal)), 0);
  return {
    daysLogged, avgCal, avgP, avgC, avgF, avgGoalCal,
    weekStart, weekEnd, weekLoggedDays: weekLoggedDates.length, weekEatenCal,
    weekTargetSoFar, weekLoggedTarget, weekTotalBudget,
    weekRemainingBudget: weekTotalBudget - weekEatenCal,
    weekBalanceSoFar: weekLoggedTarget - weekEatenCal
  };
}

/** Average daily calorie and protein gap (eaten − target) over the prior `days` completed days (non-demo). Pure. */
function recentIntakeGap(meals, goalsForDate, today = todayStr(), days = 3) {
  const goalAt = typeof goalsForDate === 'function' ? goalsForDate : () => goalsForDate;
  const from = shiftDate(today, -days), to = shiftDate(today, -1);
  const byDate = new Map();
  for (const m of Array.isArray(meals) ? meals : []) {
    if (!m || m.demo || !DATE_RE.test(m.date) || m.date < from || m.date > to) continue;
    const cur = byDate.get(m.date) || { cal: 0, p: 0 };
    cur.cal += num(m.cal); cur.p += num(m.p);
    byDate.set(m.date, cur);
  }
  const dates = [...byDate.keys()].sort();
  if (!dates.length) return { loggedDays: 0, avgCalGap: 0, avgProteinGap: 0 };
  let calGap = 0, pGap = 0;
  for (const d of dates) {
    const g = goalAt(d), eaten = byDate.get(d);
    calGap += eaten.cal - num(g?.cal);
    pGap += eaten.p - num(g?.p);
  }
  return {
    loggedDays: dates.length,
    avgCalGap: Math.round(calGap / dates.length) || 0,
    avgProteinGap: Math.round(pGap / dates.length) || 0
  };
}

const ADAPTIVE_MIN_FOOD_DAYS = 12;
const ADAPTIVE_MIN_ALIGNED_DAYS = 10;
const ADAPTIVE_MIN_WEIGH_INS = 5;
const ADAPTIVE_MIN_SPAN_DAYS = 12;
const ADAPTIVE_MAX_STEP = 100;

/** Aggregates daily non-demo calorie totals inside [fromDate .. toDate]. Pure. */
function aggregateDailyCals(meals, fromDate, toDate) {
  const map = new Map();
  for (const m of Array.isArray(meals) ? meals : []) {
    if (!m || m.demo || !DATE_RE.test(m.date) || m.date < fromDate || m.date > toDate) continue;
    map.set(m.date, (map.get(m.date) || 0) + num(m.cal));
  }
  return map;
}

/** Selects the best [startPt .. endPt] EWMA weigh-in span (preferring 12–20d, else nearest 21–27d). Pure. */
function pickAdaptiveWeightWindow(ewmaInWin) {
  if (ewmaInWin.length < ADAPTIVE_MIN_WEIGH_INS) return null;
  const endPt = ewmaInWin.at(-1);
  const cands = ewmaInWin.slice(0, -1).map(pt => ({ pt, span: daysBetween(pt.date, endPt.date) }));
  const in20 = cands.filter(x => x.span >= ADAPTIVE_MIN_SPAN_DAYS && x.span <= 20);
  const pick = in20[0] || cands.filter(x => x.span >= ADAPTIVE_MIN_SPAN_DAYS && x.span <= 27).at(-1);
  return pick ? { startPt: pick.pt, endPt, spanDays: pick.span } : null;
}

/** Applies 50/50 damping, ±100 kcal weekly step cap, and safety-floor clamping for Adaptive TDEE. Pure. */
function dampAdaptiveRecommendation(prof, currentTdee, impliedTdee) {
  const blended = Math.round(0.5 * currentTdee + 0.5 * impliedTdee);
  const step = clamp(blended - currentTdee, -ADAPTIVE_MAX_STEP, ADAPTIVE_MAX_STEP);
  let recommendedTdee = clamp(currentTdee + step, ADAPTIVE_TDEE_BOUNDS.min, ADAPTIVE_TDEE_BOUNDS.max);
  let recommendedMacros = computeMacros({ ...prof, adaptiveTdee: recommendedTdee });
  const floor = lowTargetFloor(prof, recommendedMacros);
  let hitFloor = false;
  if (prof.goalMode !== 'custom' && recommendedMacros.target < floor && recommendedTdee < currentTdee) {
    const factor = 1 - prof.deficit / 100;
    if (factor > 0) {
      const floorTdee = Math.ceil(floor / factor);
      recommendedTdee = clamp(Math.min(currentTdee, Math.max(recommendedTdee, floorTdee)), ADAPTIVE_TDEE_BOUNDS.min, ADAPTIVE_TDEE_BOUNDS.max);
      recommendedMacros = computeMacros({ ...prof, adaptiveTdee: recommendedTdee });
      hitFloor = true;
    }
  }
  return { recommendedTdee, recommendedMacros, hitFloor };
}

/** Gathers 21-day valid meal counts and 28-day EWMA weight series for Adaptive TDEE. Pure. */
function collectAdaptiveSeries(meals, weights, today, minDayCal) {
  const foodFrom = shiftDate(today, -20), weightFrom = shiftDate(today, -27);
  const dayCals = aggregateDailyCals(meals, weightFrom, today);
  const valid21Count = [...dayCals.entries()].filter(([d, cal]) => d >= foodFrom && d <= today && cal >= minDayCal).length;
  const realWeights = (Array.isArray(weights) ? weights : [])
    .filter(w => w && !w.demo && DATE_RE.test(w.date) && Number.isFinite(num(w.weight, NaN)));
  const ewmaInWin = ewmaWeightTrend(realWeights).filter(w => w.date >= weightFrom && w.date <= today);
  const weighIns = ewmaInWin.length;
  const rawSpan = weighIns >= 2 ? daysBetween(ewmaInWin[0].date, ewmaInWin.at(-1).date) : 0;
  return { dayCals, valid21Count, weighIns, rawSpan, win: pickAdaptiveWeightWindow(ewmaInWin) };
}

/** Pure-frontend Adaptive TDEE engine (21-day intake vs EWMA weight trend, damped ±100 kcal/check-in). Pure. */
function estimateAdaptiveTdee(meals, weights, calcProfile, today = todayStr()) {
  const prof = calcProfile && typeof calcProfile === 'object' ? calcProfile : DEFAULT_CALC;
  const formulaTdee = computeMacros({ ...prof, adaptiveTdee: null }).tdee;
  const curMacros = computeMacros(prof);
  const currentTdee = curMacros.tdeeSource === 'adaptive' ? curMacros.tdee : formulaTdee;
  const currentTarget = curMacros.target;
  const minDayCal = (currentTarget > 0 ? currentTarget : formulaTdee) * 0.50;
  const { dayCals, valid21Count, weighIns, rawSpan, win } = collectAdaptiveSeries(meals, weights, today, minDayCal);
  const paused = (vf, sp, minFood = ADAPTIVE_MIN_FOOD_DAYS) => ({
    status: 'paused', currentTdee, formulaTdee, validFoodDays: vf, weighIns, spanDays: sp,
    minFoodDays: minFood, minWeighIns: ADAPTIVE_MIN_WEIGH_INS, minSpanDays: ADAPTIVE_MIN_SPAN_DAYS
  });
  if (valid21Count < ADAPTIVE_MIN_FOOD_DAYS || !win || win.spanDays < ADAPTIVE_MIN_SPAN_DAYS) {
    return paused(valid21Count, win ? win.spanDays : rawSpan);
  }
  const aligned = [...dayCals.entries()].filter(([d, cal]) => d >= win.startPt.date && d <= win.endPt.date && cal >= minDayCal);
  if (aligned.length < ADAPTIVE_MIN_ALIGNED_DAYS) return paused(aligned.length, win.spanDays, ADAPTIVE_MIN_ALIGNED_DAYS);
  const avgIntake = aligned.reduce((s, [, cal]) => s + cal, 0) / aligned.length;
  const deltaKg = win.endPt.trend - win.startPt.trend;
  const rawImplied = avgIntake - (deltaKg * KCAL_PER_KG) / win.spanDays;
  const hiBound = Math.min(ADAPTIVE_TDEE_BOUNDS.max, formulaTdee * 1.45);
  const loBound = Math.min(hiBound, Math.max(ADAPTIVE_TDEE_BOUNDS.min, formulaTdee * 0.65));
  const impliedTdee = Math.round(clamp(rawImplied, loBound, hiBound));
  const { recommendedTdee, recommendedMacros, hitFloor } = dampAdaptiveRecommendation(prof, currentTdee, impliedTdee);
  const deltaTdee = recommendedTdee - currentTdee;
  const deltaTarget = recommendedMacros.target - currentTarget;
  const needsAdjustment = prof.goalMode !== 'custom' && formulaTdee <= ADAPTIVE_TDEE_BOUNDS.max
    && (Math.abs(deltaTdee) >= 60 || Math.abs(deltaTarget) >= 50) && !recommendedMacros.overflow;
  return {
    status: 'ready', currentTdee, formulaTdee, impliedTdee, recommendedTdee,
    recommendedTarget: recommendedMacros.target, currentTarget, deltaTdee, deltaTarget,
    avgIntake: Math.round(avgIntake), deltaKg: round1(deltaKg) || 0, spanDays: win.spanDays,
    validFoodDays: aligned.length, weighIns, needsAdjustment, hitFloor
  };
}

/** 'weightOnly' | 'onTarget' | 'over' | 'under' for one day in the history table. */
function dayStatus(dayCal, goalCal, mealCount) {
  if (mealCount === 0) return 'weightOnly';
  const diff = dayCal - goalCal;
  if (Math.abs(diff) <= CONFIG.ui.onTargetToleranceKcal) return 'onTarget';
  return diff > 0 ? 'over' : 'under';
}

const mealPeriod = time => {
  const h = parseInt(time, 10);
  return MEAL_PERIODS.find(p => h >= p.from && h < p.to) || LATE_PERIOD;
};

/* Editable analysis items store per-gram density `d`. Weight and portion edits
 * recompute nutrients from the density, so repeated edits never accumulate error. */
function toEditableItem(raw) {
  const weight = Math.max(1, num(raw.weight, 100));
  return { name: String(raw.name || '').slice(0, 80), weight,
    d: { cal: num(raw.cal) / weight, p: num(raw.p) / weight, c: num(raw.c) / weight, f: num(raw.f) / weight },
    ...(raw.src ? { src: raw.src, range: raw.range } : {}) };
}
const effectiveWeight = (item, portion) => item.weight * portion;
function itemNutrients(item, portion) {
  const w = effectiveWeight(item, portion);
  return { cal: Math.round(item.d.cal * w), p: round1(item.d.p * w), c: round1(item.d.c * w), f: round1(item.d.f * w) };
}

/** Energy from macros with the general Atwater factors (4 / 4 / 9 kcal per gram). */
const kcalFromMacros = (p, c, f) => 4 * p + 4 * c + 9 * f;

/** Physical ceiling: 100 g of food cannot contain more than 100 g of P + C + F combined.
 *  Negative values are clamped to 0 (marked clamped); sums > 100 are scaled proportionally so rounded P + C + F <= 100.0. Pure. */
function clampMacrosPer100({ p, c, f }) {
  const rp = num(p), rc = num(c), rf = num(f);
  const hadNeg = rp < 0 || rc < 0 || rf < 0;
  const P = Math.max(0, rp), C = Math.max(0, rc), F = Math.max(0, rf);
  const sum = P + C + F;
  if (sum <= 100) return { p: P, c: C, f: F, clamped: hadNeg };
  const s = 100 / sum;
  const out = { p: round1(P * s), c: round1(C * s), f: round1(F * s) };
  let excess = round1(out.p + out.c + out.f - 100);
  while (excess > 0) {
    const top = out.p >= out.c && out.p >= out.f ? 'p' : out.c >= out.f ? 'c' : 'f';
    out[top] = round1(out[top] - Math.min(excess, out[top]));
    excess = round1(out.p + out.c + out.f - 100);
  }
  return { ...out, clamped: true };
}

/** Converts the model's per-100 g macros into absolute amounts for the estimated weight.
 *  Calories are computed here rather than asked from the model, so they always match P/C/F. */
function per100gToAbsolute(apiItem) {
  const weight = Math.max(1, num(apiItem.weight, 100)), k = weight / 100;
  const m = clampMacrosPer100({ p: apiItem.proteinPer100g, c: apiItem.carbsPer100g, f: apiItem.fatPer100g });
  const p = m.p * k, c = m.c * k, f = m.f * k;
  return { name: apiItem.name, weight, cal: kcalFromMacros(p, c, f), p, c, f };
}

/** Builds the Meal to store from the analysis being edited (portion already applied). */
function mealFromAnalysis(analysis, { portion, name, date, time, reasoning }) {
  const items = analysis.items.map(it => roundItem({ name: it.name, weight: Math.round(effectiveWeight(it, portion)), ...itemNutrients(it, portion) }));
  return { id: uid(), date, time, name, angleCount: analysis.angleCount, reasoning: String(reasoning || '').slice(0, 1000), ...roundedTotals(items), items,
    ...(analysis.photoId ? { photoId: analysis.photoId } : {}), ...(analysis.source ? { source: analysis.source } : {}) };
}

/* Saved-meal editor rows keep the displayed (rounded) values plus a per-gram density `d`.
 * A weight edit recomputes from the density, so repeated edits never accumulate rounding
 * error; a nutrient edit updates the density, so a later weight edit keeps that correction. */
const EDIT_FIELDS = ['cal', 'p', 'c', 'f'];
function toEditRow(it) {
  const row = roundItem({ name: it.name, weight: Math.max(0, Math.round(num(it.weight))), cal: it.cal, p: it.p, c: it.c, f: it.f });
  row.d = row.weight > 0 ? Object.fromEntries(EDIT_FIELDS.map(k => [k, num(it[k]) / num(it.weight)])) : null;
  return row;
}
/** New weight → nutrients from density. The density survives a temporary weight of 0
 *  (user clearing the field before typing), so 150 → 0 → 150 restores the original values.
 *  Rows that never had a density keep their values and derive one from the new weight. */
function rescaleEditRow(row, weight) {
  if (row.d) return { ...roundItem({ ...row, weight, ...Object.fromEntries(EDIT_FIELDS.map(k => [k, row.d[k] * weight])) }), d: row.d };
  return { ...row, weight, d: weight > 0 ? Object.fromEntries(EDIT_FIELDS.map(k => [k, num(row[k]) / weight])) : null };
}
/** Editing protein/carbs/fat recomputes kcal (4/4/9) so the row stays consistent;
 *  editing kcal directly keeps the typed value (user override). */
function setEditRowValue(row, field, value) {
  const next = { ...row, [field]: field === 'cal' ? Math.round(value) : round1(value) };
  if (field !== 'cal') next.cal = Math.round(kcalFromMacros(next.p, next.c, next.f));
  if (next.weight > 0) next.d = Object.fromEntries(EDIT_FIELDS.map(k => [k, num(next[k]) / next.weight]));
  return next;
}
/** Returns `meal` with new name/time/items and totals recomputed from the items. */
function withEditedItems(meal, { name, time, date, items }) {
  const clean = items.map(it => roundItem({ name: String(it.name).trim().slice(0, 80), weight: Math.max(0, Math.round(num(it.weight))),
    cal: Math.max(0, num(it.cal)), p: Math.max(0, num(it.p)), c: Math.max(0, num(it.c)), f: Math.max(0, num(it.f)) }));
  return { ...meal, name: name || meal.name, time: TIME_RE.test(time) ? time : meal.time, date: DATE_RE.test(date) ? date : meal.date,
    items: clean, ...roundedTotals(clean) };
}

/** A copy of a meal logged again on another date and time (photos and favorite link kept). Pure. */
const mealCopy = (meal, date, time) => ({ ...meal, id: uid(), date, time, demo: undefined });

/** Content fingerprint used to find records that are still identical copies of each other. */
const mealSignature = m => JSON.stringify([m.name, m.cal, m.p, m.c, m.f, m.items.map(i => [i.name, i.weight, i.cal, i.p, i.c, i.f])]);
/** "10/18 – 10/21" style range for a list of meals. */
function dateRangeLabel(meals) {
  const dates = meals.map(m => m.date).sort(), first = dates[0].slice(5).replace('-', '/'), last = dates.at(-1).slice(5).replace('-', '/');
  return first === last ? first : `${first} – ${last}`;
}

/** Links meals to favorites with the same name (used for data created before favorite ids existed). */
function linkMealsToFavoritesByName(meals, favs) {
  const idByName = new Map(favs.map(f => [f.name, f.id]));
  return meals.map(m => (!m.favId && idByName.has(m.name) ? { ...m, favId: idByName.get(m.name) } : m));
}

const favoriteFromMeal = m => ({ name: m.name, cal: m.cal, p: m.p, c: m.c, f: m.f, reasoning: m.reasoning || '', items: m.items });
function mealFromFavorite(fav, date, time, mult = 1) {
  const k = Number.isFinite(mult) && mult > 0 ? mult : 1;
  const baseItems = Array.isArray(fav.items) && fav.items.length ? fav.items.map(sanitizeItem)
    : [{ name: fav.name, weight: 350, cal: fav.cal, p: fav.p, c: fav.c, f: fav.f }];   // legacy favorites have no item list
  const items = k === 1 ? baseItems : baseItems.map(it => roundItem({
    ...it, weight: Math.round(it.weight * k), cal: it.cal * k, p: it.p * k, c: it.c * k, f: it.f * k
  }));
  const name = k === 0.5 ? `${fav.name}${t('halfPortionSuffix')}`.slice(0, 120) : fav.name;
  const totals = k === 1 ? { cal: fav.cal, p: fav.p, c: fav.c, f: fav.f } : roundedTotals(items);
  return {
    id: uid(), date, time, name, angleCount: 0, reasoning: fav.reasoning || '',
    ...totals, items, favId: fav.id
  };
}
/** Distinct non-demo meals in [today - days .. today] not already in favorites, ranked by frequency then recency. Pure. */
function recentUniqueMeals(meals, favorites, today = todayStr(), days = 7, limit = 6) {
  if (!DATE_RE.test(today) || !(limit > 0)) return [];
  const norm = s => cleanText(s, 120).toLowerCase();
  const favNames = new Set((Array.isArray(favorites) ? favorites : []).map(f => norm(f?.name)).filter(Boolean));
  const from = shiftDate(today, -Math.max(0, Math.round(num(days, 7))));
  const groups = new Map();
  for (const m of Array.isArray(meals) ? meals : []) {
    if (!m || m.demo || !DATE_RE.test(m.date) || m.date < from || m.date > today) continue;
    const key = norm(m.name);
    if (!key || favNames.has(key)) continue;
    const stamp = `${m.date} ${TIME_RE.test(m.time) ? m.time : '00:00'}`;
    const cur = groups.get(key);
    if (!cur) groups.set(key, { count: 1, latest: stamp, meal: m });
    else {
      cur.count += 1;
      if (stamp >= cur.latest) { cur.latest = stamp; cur.meal = m; }
    }
  }
  return [...groups.values()]
    .sort((a, b) => (b.count - a.count) || b.latest.localeCompare(a.latest))
    .slice(0, limit)
    .map(g => ({ ...g.meal, count: g.count }));
}
/** Non-demo meals from the day before `targetDate`, sorted chronologically by time. Pure. */
function yesterdayMealsFor(meals, targetDate = todayStr()) {
  if (!DATE_RE.test(targetDate)) return [];
  const prev = shiftDate(targetDate, -1);
  return (Array.isArray(meals) ? meals : [])
    .filter(m => m && !m.demo && m.date === prev)
    .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
}
/** A hand-entered favorite always has kcal and protein; carbs and fat are optional.
 *  When both are omitted/blank, carbs default to 50 % of energy (capped by protein) and fat takes the rest. */
function favoriteFromForm(name, calInput, proteinInput, carbsInput = '', fatInput = '') {
  const cal = Math.max(1, Math.round(num(calInput, 500)));
  const p = Math.max(0, Math.round(num(proteinInput, (cal * 0.25) / 4)));
  const hasC = carbsInput !== undefined && carbsInput !== null && String(carbsInput).trim() !== '' && Number.isFinite(num(carbsInput, NaN));
  const hasF = fatInput !== undefined && fatInput !== null && String(fatInput).trim() !== '' && Number.isFinite(num(fatInput, NaN));
  let c, f;
  if (hasC && hasF) {
    c = Math.max(0, Math.round(num(carbsInput, 0)));
    f = Math.max(0, Math.round(num(fatInput, 0)));
  } else if (hasC) {
    c = Math.max(0, Math.round(num(carbsInput, 0)));
    f = Math.max(0, Math.round((cal - p * 4 - c * 4) / 9));
  } else if (hasF) {
    f = Math.max(0, Math.round(num(fatInput, 0)));
    c = Math.max(0, Math.round((cal - p * 4 - f * 9) / 4));
  } else {
    c = Math.max(0, Math.min(Math.round((cal * 0.5) / 4), Math.floor((cal - p * 4) / 4)));
    f = Math.max(0, Math.round((cal - p * 4 - c * 4) / 9));
  }
  return { id: uid(), name, cal, p, c, f, reasoning: '' };
}

/* Meal suggestions: which meals are left and what each should hold. The app does this arithmetic;
 * the model only proposes foods for the targets it is given (see buildSuggestPrompt). */
const minutesOf = hhmm => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };
/** Minutes since 04:00-based "meal day": 00:00–03:59 belongs to the previous evening's 宵夜. */
const mealDayMinutes = min => (min < 240 ? min + 1440 : min);
const slotOf = hhmm => { const m = mealDayMinutes(minutesOf(hhmm)); return MEAL_SLOTS.find(s => m >= s.from && m < s.to)?.id || 'night'; };
/**
 * Meals still to plan: the main meals not logged yet whose time has not passed; late in the evening, 宵夜.
 * Pure (unit-tested).
 */
function defaultSlots(nowHHMM, mealTimes) {
  const now = mealDayMinutes(minutesOf(nowHHMM)), eaten = new Set(mealTimes.map(slotOf));
  const main = MEAL_SLOTS.filter(s => s.id !== 'night' && !eaten.has(s.id) && s.to > now).map(s => s.id);
  return main.length ? main : eaten.has('night') ? [] : ['night'];
}
/**
 * Divides what is left of the day over the chosen meals by their usual share.
 * mode 'normal': the shares of what is left; 'tight' (less left than the meals' minimums) or 'over' (nothing left):
 * each meal gets its minimum as a light, protein-first meal — never "skip it".
 * Every target adds up (cal = 4p + 4c + 9f), so the model is never given numbers that contradict each other: calories
 * and protein are set first, and what protein leaves is split between carbohydrate and fat — in proportion to what is
 * left of them today, or 0.45 : 0.25 (LIGHT_MEAL_SPLIT) for a light meal or when neither is left. Protein is never cut
 * (someone may want one meal to make up for the day's protein). A light meal, or one whose protein would take all its
 * calories, still keeps the carbohydrate and fat part of its minimum (70 % of minKcal), so the target stays a real meal
 * (not "56 g protein, 0 carbs, 0 fat") and the calories rise by what the extra protein adds. Pure (unit-tested).
 */
function mealTargets(left, slotIds) {
  const slots = MEAL_SLOTS.filter(s => slotIds.includes(s.id));
  const shares = slots.reduce((a, s) => a + s.share, 0), minimum = slots.reduce((a, s) => a + s.minKcal, 0);
  const mode = left.cal <= 0 ? 'over' : left.cal < minimum ? 'tight' : 'normal';
  const pos = k => Math.max(0, left[k]);
  const [lightP, lightC, lightF] = LIGHT_MEAL_SPLIT;
  const meals = slots.map(s => {
    const k = s.share / shares, light = mode !== 'normal';
    const cal = light ? s.minKcal : Math.round(left.cal * k);
    const p = Math.max(light ? Math.round(cal * lightP / KCAL_PER_G.p) : 0, Math.round(pos('p') * k));
    const minRest = s.minKcal * (lightC + lightF);
    const rest = Math.max(cal - p * KCAL_PER_G.p, light || cal <= p * KCAL_PER_G.p ? minRest : 0);
    const cKcal = light ? lightC : pos('c') * KCAL_PER_G.c, fKcal = light ? lightF : pos('f') * KCAL_PER_G.f;
    const fatShare = cKcal + fKcal > 0 ? fKcal / (cKcal + fKcal) : lightF / (lightC + lightF);
    const f = Math.round(rest * fatShare / KCAL_PER_G.f), c = Math.max(0, Math.round((rest - f * KCAL_PER_G.f) / KCAL_PER_G.c));
    return { slot: s.id, cal: Math.round(kcalFromMacros(p, c, f)), p, c, f };
  });
  return { mode, meals };
}
/** "Have you forgotten to log something?": late in the day with very little logged. Pure. */
const looksUnderLogged = (nowHHMM, eatenCal, goalCal, mealCount) =>
  minutesOf(nowHHMM) >= 17 * 60 && mealCount <= 1 && eatenCal < goalCal * 0.3;

/** The ticked references that still exist, in list order, as sent to the model: "筷子 長 22.5 cm". Pure. */
const refTexts = (refs, onIds) => refs.filter(r => onIds.includes(r.id)).map(r => `${r.name} ${r.size}`);
