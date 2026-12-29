'use strict';
/* =====================================================================
 * NutriLens AI — pure domain logic (BMR/TDEE/macros, goals, meals, targets)
 * ===================================================================== */

/* ── 5. Domain logic (pure) ─────────────────────────────────────────── */

/** Energy per gram (Atwater factors). */
const KCAL_PER_G = { p: 4, c: 4, f: 9 };
const KCAL_PER_KG = 7700;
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

/**
 * Resolves BMR (always Mifflin-St Jeor so optional fields never alter calorie estimates)
 * and protein reference weight (actual body weight by default, or LBM-scaled only when body fat % is explicitly entered).
 */
function computeBodyBasis(s) {
  const bmi = round1(computeBmi(s.weight, s.height));
  const bmr = 10 * s.weight + 6.25 * s.height - 5 * s.age + (s.gender === 'female' ? -161 : 5);
  const bf = validBodyFatPct(s.bodyFatPct);
  if (bf !== null) {
    const rawLbm = s.weight * (1 - bf / 100);
    const proteinRefWeight = round1(Math.min(s.weight, rawLbm / LBM_REF_DIVISOR));
    return { bmi, lbm: round1(rawLbm), bmr, bmrMethod: 'mifflin', proteinRefWeight, proteinBasis: 'lbm' };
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
/* exported movingAverage, weightChange */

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

/**
 * Summarizes the latest waist measurement and its change against a baseline 2-4 weeks earlier
 * (falls back to >= minDays, then earliest available). Pure.
 */
function waistChangeDetail(list, minDays = 7, maxDays = 35) {
  if (!Array.isArray(list) || !list.length) return null;
  const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
  const latest = sorted.at(-1);
  const earlier = sorted.slice(0, -1).filter(w => w.date < latest.date);
  if (!earlier.length) return { latest, delta: null, days: null, baseDate: null };
  const withAge = earlier.map(w => ({ w, age: daysBetween(w.date, latest.date) }));
  const ideal = withAge.filter(x => x.age >= 14 && x.age <= maxDays).at(-1)
    || withAge.filter(x => x.age >= minDays && x.age <= maxDays).at(-1)
    || withAge.at(-1);
  return { latest, delta: round1(latest.cm - ideal.w.cm), days: ideal.age, baseDate: ideal.w.date };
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

/** Gathers 21 completed days of valid meals (excluding in-progress `today`) and 28-day EWMA weights for Adaptive TDEE. Pure. */
function collectAdaptiveSeries(meals, weights, today, minDayCal) {
  const foodTo = shiftDate(today, -1);
  const foodFrom = shiftDate(today, -21), weightFrom = shiftDate(today, -27);
  const dayCals = aggregateDailyCals(meals, weightFrom, foodTo);
  const valid21Count = [...dayCals.entries()].filter(([d, cal]) => d >= foodFrom && d <= foodTo && cal >= minDayCal).length;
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

const itemGroupMeta = it => {
  const meta = {};
  if (Number.isInteger(it?.groupIdx) && it.groupIdx >= 0) meta.groupIdx = it.groupIdx;
  if (typeof it?.groupLabel === 'string' && it.groupLabel) meta.groupLabel = it.groupLabel;
  if (Number.isFinite(it?.sharePct) && it.sharePct !== 100) meta.sharePct = it.sharePct;
  return meta;
};
/* Editable analysis items store per-gram density `d`. Weight and portion edits
 * recompute nutrients from the density, so repeated edits never accumulate error. */
function toEditableItem(raw) {
  const weight = Math.max(1, num(raw?.weight, 100));
  return { name: String(raw?.name || '').slice(0, 80), weight,
    d: {
      cal: Math.max(0, num(raw?.cal)) / weight, p: Math.max(0, num(raw?.p)) / weight,
      c: Math.max(0, num(raw?.c)) / weight, f: Math.max(0, num(raw?.f)) / weight
    },
    ...itemGroupMeta(raw),
    ...(raw?.src ? { src: raw.src, range: raw.range } : {}) };
}
const effectiveWeight = (item, portion) => item.weight * portion;
function itemNutrients(item, portion) {
  const w = effectiveWeight(item, portion);
  if (!(w > 0) && item.flat) {
    return {
      cal: Math.round(item.flat.cal * portion), p: round1(item.flat.p * portion),
      c: round1(item.flat.c * portion), f: round1(item.flat.f * portion)
    };
  }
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
  // Guard against extreme values whose sum overflows to Infinity (e.g. 1e308): scale down before normalizing.
  const maxV = Math.max(P, C, F);
  const s = Number.isFinite(sum) ? (100 / sum) : (100 / ((P / maxV) + (C / maxV) + (F / maxV)) / maxV);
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
  const weight = clamp(num(apiItem?.weight, 100), 1, 3000), k = weight / 100;
  const m = clampMacrosPer100({ p: apiItem?.proteinPer100g, c: apiItem?.carbsPer100g, f: apiItem?.fatPer100g });
  const p = m.p * k, c = m.c * k, f = m.f * k;
  return { name: String(apiItem?.name || '').slice(0, 80), weight, cal: kcalFromMacros(p, c, f), p, c, f };
}

/** Builds the Meal to store from the analysis being edited (portion already applied). */
function mealFromAnalysis(analysis, { portion, name, date, time, reasoning }) {
  const items = analysis.items.map(it => ({
    ...roundItem({ name: it.name, weight: Math.round(effectiveWeight(it, portion)), ...itemNutrients(it, portion) }),
    ...itemGroupMeta(it)
  }));
  return { id: uid(), date, time, name, angleCount: analysis.angleCount, reasoning: String(reasoning || '').slice(0, 2000),
    ...roundedTotals(items), items,
    ...(analysis.photoId ? { photoId: analysis.photoId } : {}), ...(analysis.source ? { source: analysis.source } : {}) };
}

/** Deterministically scales one course result by a shared-dish multiplier (10–150%, default 100%). Pure. */
function applyGroupShare(result, sharePct = 100) {
  if (!result || !Array.isArray(result.items)) return result;
  const pct = clamp(Math.round(num(sharePct, 100)), 10, 150);
  if (pct === 100) return result;
  const k = pct / 100;
  const hasVal = v => v !== null && v !== undefined;
  const scaleLedger = l => (l ? { A: round1(num(l.A) * k), B: round1(num(l.B) * k), C: round1(num(l.C) * k), D: round1(num(l.D) * k) } : l);
  const items = result.items.map(it => {
    const next = {
      ...it,
      weight: Math.max(1, round1(num(it.weight) * k)),
      cal: round1(num(it.cal) * k), p: round1(num(it.p) * k), c: round1(num(it.c) * k), f: round1(num(it.f) * k),
      sharePct: pct
    };
    if (it.range) {
      const lo = Math.round(num(it.range.lowCal) * k), hi = Math.round(num(it.range.highCal) * k);
      next.range = { lowCal: Math.min(lo, hi), highCal: Math.max(lo, hi) };
    }
    if (it.src) {
      next.src = {
        ...it.src,
        ...(hasVal(it.src.oilG) ? { oilG: round1(num(it.src.oilG) * k) } : {}),
        ...(hasVal(it.src.drizzleG) ? { drizzleG: round1(num(it.src.drizzleG) * k) } : {}),
        ...(hasVal(it.src.sauceOilG) ? { sauceOilG: round1(num(it.src.sauceOilG) * k) } : {}),
        ...(hasVal(it.src.soupOilG) ? { soupOilG: round1(num(it.src.soupOilG) * k) } : {}),
        ...(hasVal(it.src.coatingCarbG) ? { coatingCarbG: round1(num(it.src.coatingCarbG) * k) } : {}),
        ...(hasVal(it.src.packageKcal) ? { packageKcal: Math.max(1, Math.round(num(it.src.packageKcal) * k)) } : {}),
        ...(hasVal(it.src.labelKcal) ? { labelKcal: Math.max(1, Math.round(num(it.src.labelKcal) * k)) } : {}),
        ...(Array.isArray(it.src.estimates) ? { estimates: it.src.estimates.map(v => Math.max(1, Math.round(num(v) * k))) } : {}),
        ...(it.src.ledger ? { ledger: scaleLedger(it.src.ledger) } : {}),
        ...(Array.isArray(it.src.fatRange) ? { fatRange: it.src.fatRange.map(v => round1(num(v) * k)) } : {})
      };
    }
    return next;
  });
  return { ...result, items, sharePct: pct };
}

/** Deterministically merges multiple independently analyzed course outputs into one unified AnalysisResult. Pure. */
function mergeBatchGroupResults(groupOutputs, { lang: l = 'zh' } = {}) {
  const list = (Array.isArray(groupOutputs) ? groupOutputs : []).filter(g => g?.result && Array.isArray(g.result.items));
  const items = [];
  const names = [], reasons = [], models = [], searches = [], seenSearch = new Set();
  let angleCount = 0, totalMs = 0, metaMs = 0, attempts = 0, thoughts = 0, prompt = 0, out = 0, cached = 0;
  let thinkingLevel = null, searchOffered = false, isClaude = false;
  let anyPrecise = false, allDemo = list.length > 0;
  list.forEach((entry, idx) => {
    const sharePct = clamp(Math.round(num(entry.sharePct, 100)), 10, 150);
    const scaled = applyGroupShare(entry.result, sharePct);
    const groupIdx = Number.isInteger(entry.groupIdx) ? entry.groupIdx : idx;
    const label = String(entry.label || (l === 'en' ? `Course ${idx + 1}` : `第 ${idx + 1} 道`)).slice(0, 40);
    if (scaled.name) names.push(String(scaled.name).trim());
    if (scaled.reasoning) reasons.push(list.length > 1 ? `【${label}】${String(scaled.reasoning).trim()}` : String(scaled.reasoning).trim());
    if (scaled.modelUsed && !models.includes(scaled.modelUsed)) models.push(scaled.modelUsed);
    const m = scaled.meta;
    if (m && typeof m === 'object') {
      metaMs += Math.max(0, num(m.ms, num(scaled.totalMs, 0)));
      attempts += Math.max(0, Math.round(num(m.attempts, 1)));
      thoughts += Math.max(0, Math.round(num(m.thoughts, 0)));
      prompt += Math.max(0, Math.round(num(m.prompt, 0)));
      out += Math.max(0, Math.round(num(m.out, 0)));
      cached += Math.max(0, Math.round(num(m.cached, 0)));
      if (!thinkingLevel && m.thinkingLevel) thinkingLevel = m.thinkingLevel;
      if (m.searchOffered) searchOffered = true;
      if (m.claude) isClaude = true;
      if (Array.isArray(m.searches)) {
        for (const q of m.searches) {
          const s = String(q || '').trim();
          if (s && !seenSearch.has(s)) { seenSearch.add(s); searches.push(s); }
        }
      }
    }
    angleCount += Math.max(0, Math.round(num(entry.photoCount ?? scaled.angleCount, 0)));
    totalMs += Math.max(0, num(scaled.totalMs, 0));
    if (scaled.precise) anyPrecise = true;
    if (!scaled.isDemo) allDemo = false;
    for (const it of scaled.items) {
      items.push({ ...it, groupIdx, groupLabel: label, ...(sharePct !== 100 ? { sharePct } : {}) });
    }
  });
  const sep = l === 'en' ? ', ' : '、';
  let name = names[0] || (l === 'en' ? 'Multi-course meal' : '多道餐點');
  if (names.length === 2) name = `${names[0]}${sep}${names[1]}`;
  else if (names.length >= 3) {
    name = l === 'en'
      ? `${names[0]}, ${names[1]} + ${names.length - 2} more`
      : `${names[0]}、${names[1]} 等 ${names.length} 道`;
  }
  const totals = roundedTotals(items);
  return {
    name: name.slice(0, 120),
    reasoning: reasons.join('\n').slice(0, 2000),
    angleCount,
    ...totals,
    items,
    modelUsed: models[0] || '',
    meta: {
      model: models[0] || '', ms: metaMs || totalMs, attempts: Math.max(1, attempts),
      thoughts, prompt, out, cached, searches, searchOffered,
      ...(thinkingLevel ? { thinkingLevel } : {}),
      ...(isClaude ? { claude: true } : {})
    },
    precise: anyPrecise,
    isDemo: allDemo,
    totalMs,
    groupCount: list.length
  };
}

/** Converts HH:MM to minutes since midnight (NaN if invalid). Pure. */
function timeToMinutes(hhmm) {
  if (typeof hhmm !== 'string' || !TIME_RE.test(hhmm)) return NaN;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** Finds the closest non-demo meal on the same date within ±maxDiffMin (default 180 min / 3h). Pure. */
function findMergeableMeal(meals, date, time, maxDiffMin = 180) {
  if (!Array.isArray(meals) || !DATE_RE.test(date)) return null;
  const targetMin = timeToMinutes(time);
  if (!Number.isFinite(targetMin)) return null;
  let best = null, bestDiff = Infinity;
  for (const m of meals) {
    if (!m || m.demo || m.date !== date) continue;
    const mm = timeToMinutes(m.time);
    if (!Number.isFinite(mm)) continue;
    const diff = Math.abs(mm - targetMin);
    if (diff <= maxDiffMin && (diff < bestDiff || (diff === bestDiff && (!best || String(m.time) >= String(best.time))))) {
      best = m; bestDiff = diff;
    }
  }
  return best;
}

/** Merges a new analysis Meal into an existing Meal, tagging course labels and recomputing rounded totals. Pure. */
function mergeAnalysisIntoMeal(existing, addition, { lang: l = 'zh' } = {}) {
  const baseLabel = String(existing.name || (l === 'en' ? 'Earlier' : '原有餐點')).trim().slice(0, 24);
  const addLabel = String(addition.name || (l === 'en' ? 'Added' : '加點')).trim().slice(0, 24);
  const rawBase = Array.isArray(existing.items) && existing.items.length
    ? existing.items
    : [{ name: existing.name, weight: 0, cal: existing.cal, p: existing.p, c: existing.c, f: existing.f }];
  const baseItems = rawBase.map(it => ({
    ...roundItem(it),
    ...itemGroupMeta(it),
    ...(it.groupLabel ? {} : { groupIdx: 0, groupLabel: baseLabel })
  }));
  const maxBaseGroup = baseItems.reduce((mx, it) => (Number.isInteger(it.groupIdx) && it.groupIdx > mx ? it.groupIdx : mx), 0);
  const addItems = (Array.isArray(addition.items) ? addition.items : []).map(it => ({
    ...roundItem(it),
    ...itemGroupMeta(it),
    groupIdx: Number.isInteger(it.groupIdx) ? maxBaseGroup + 1 + it.groupIdx : maxBaseGroup + 1,
    groupLabel: it.groupLabel || addLabel
  }));
  const items = [...baseItems, ...addItems];
  const angleCount = Math.min(CONFIG.photos.maxPerMeal, Math.max(0, Math.round(num(existing.angleCount)))
    + Math.max(0, Math.round(num(addition.angleCount))));
  const reasoning = [existing.reasoning, addition.reasoning].map(s => String(s || '').trim()).filter(Boolean).join('\n').slice(0, 2000);
  const merged = {
    ...existing,
    favId: undefined,
    angleCount,
    reasoning,
    ...roundedTotals(items),
    items,
    ...(existing.photoId || addition.photoId ? { photoId: existing.photoId || addition.photoId } : {})
  };
  if (angleCount > 0 && merged.source === 'text') delete merged.source;
  return merged;
}

/* Saved-meal editor rows keep the displayed (rounded) values plus a per-gram density `d`.
 * A weight edit recomputes from the density, so repeated edits never accumulate rounding
 * error; a nutrient edit updates the density, so a later weight edit keeps that correction. */
const EDIT_FIELDS = ['cal', 'p', 'c', 'f'];
function toEditRow(it) {
  const row = {
    ...roundItem({ name: it.name, weight: Math.max(0, Math.round(num(it.weight))), cal: it.cal, p: it.p, c: it.c, f: it.f }),
    ...itemGroupMeta(it)
  };
  row.d = row.weight > 0 ? Object.fromEntries(EDIT_FIELDS.map(k => [k, num(it[k]) / num(it.weight)])) : null;
  return row;
}
/** New weight → nutrients from density. The density survives a temporary weight of 0
 *  (user clearing the field before typing), so 150 → 0 → 150 restores the original values.
 *  Rows that never had a density keep their values and derive one from the new weight. */
function rescaleEditRow(row, weight) {
  if (row.d) return { ...roundItem({ ...row, weight, ...Object.fromEntries(EDIT_FIELDS.map(k => [k, row.d[k] * weight])) }), ...itemGroupMeta(row), d: row.d };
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
  const clean = items.map(it => ({
    ...roundItem({ name: String(it.name).trim().slice(0, 80), weight: Math.max(0, Math.round(num(it.weight))),
      cal: Math.max(0, num(it.cal)), p: Math.max(0, num(it.p)), c: Math.max(0, num(it.c)), f: Math.max(0, num(it.f)) }),
    ...itemGroupMeta(it)
  }));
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

/* ── API usage & cost ledger helpers (pure) ─────────────────────────── */
const USAGE_KINDS = ['analyze', 'suggest', 'refine', 'voice'];

/** Looks up list pricing (USD per 1M tokens) for a Gemini model id. Pure. */
function pricingForModel(model) {
  const table = CONFIG.gemini.pricing, id = String(model || '').toLowerCase();
  if (Object.hasOwn(table, id)) return table[id];
  if (/flash-lite/i.test(id)) return table['gemini-3.5-flash-lite'];
  if (/neon|pro/i.test(id)) return table['gemini-4-neon'];
  if (/hydrogen/i.test(id)) return table['gemini-4-hydrogen'];
  return table['gemini-3.8-flash'];
}

/** Estimates USD cost of one Gemini run from its usageMetadata (non-cached in + cached in + out + thoughts). Pure. */
function estimateRunCostUsd(run) {
  const u = run?.usage;
  if (!u || typeof u !== 'object') return 0;
  const p = pricingForModel(run.model);
  const prompt = Math.max(0, num(u.promptTokenCount, 0));
  const cached = Math.min(prompt, Math.max(0, num(u.cachedContentTokenCount, 0)));
  const nonCached = Math.max(0, prompt - cached);
  const out = Math.max(0, num(u.candidatesTokenCount, 0));
  const thoughts = Math.max(0, num(u.thoughtsTokenCount, 0));
  return (nonCached * p.in + cached * p.cached + (out + thoughts) * p.out) / 1_000_000;
}

/** Maps an ISO timestamp to local YYYY-MM-DD (matching todayStr()). Pure. */
function localDateFromIso(iso, fallback = todayStr()) {
  if (!iso) return fallback;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? fallback : fmtDate(d);
}

/** Maps a perfLog record to one of USAGE_KINDS ('analyze' | 'suggest' | 'refine' | 'voice'). Pure. */
function usageKindOf(rec) {
  const am = rec?.analysisMode, m = rec?.mode;
  if (am === 'suggest') return 'suggest';
  if (am === 'refine' || m === 'refine') return 'refine';
  if (am === 'voice' || m === 'voice') return 'voice';
  return 'analyze';
}

const isPlainObj = v => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const ownObj = (map, key) => (isPlainObj(map) && Object.hasOwn(map, key) && isPlainObj(map[key]) ? map[key] : null);

/**
 * Folds one diagnostics record into a compact daily ledger ({ v: 1, seeded: true, byDate: { [YYYY-MM-DD]: day } })
 * and prunes days older than maxDays. Ignores demo runs and records without non-aborted API runs.
 * Optional `fromRunIdx` and `countOp` allow idempotent incremental folding on BatchJob checkpoint resumes. Pure.
 */
function foldPerfIntoUsage(ledger, rec, maxDays = CONFIG.gemini.usageRetentionDays, today = todayStr(), opts = {}) {
  const base = isPlainObj(ledger) && isPlainObj(ledger.byDate) ? ledger : { v: 1, seeded: true, byDate: {} };
  if (!rec || rec.mode === 'demo' || !Array.isArray(rec.runs)) return base;
  const fromIdx = Math.max(0, Math.floor(num(opts?.fromRunIdx, 0)));
  const countOp = opts?.countOp !== false ? 1 : 0;
  const runs = rec.runs.slice(fromIdx).filter(r => r && typeof r.model === 'string' && r.model && r.result !== 'aborted');
  if (!runs.length) return base;
  const date = localDateFromIso(rec.at, today);
  const rawPrev = ownObj(base.byDate, date) || {};
  const byKind = { ...(isPlainObj(rawPrev.byKind) ? rawPrev.byKind : {}) };
  const byModel = Object.assign(Object.create(null), isPlainObj(rawPrev.byModel) ? rawPrev.byModel : {});
  let recUsd = 0;
  for (const r of runs) {
    const usd = estimateRunCostUsd(r), ok = r.result === 'ok' ? 1 : 0;
    const ms = ok ? Math.max(0, num(r.endMs, 0) - num(r.startMs, 0)) : 0;
    recUsd += usd;
    if (r.model === '__proto__') continue;
    const cur = ownObj(byModel, r.model) || {};
    byModel[r.model] = {
      calls: num(cur.calls, 0) + 1, ok: num(cur.ok, 0) + ok,
      okMs: num(cur.okMs, 0) + ms, usd: num(cur.usd, 0) + usd
    };
  }
  const kind = usageKindOf(rec), prevK = ownObj(byKind, kind) || {};
  byKind[kind] = { ops: num(prevK.ops, 0) + countOp, usd: num(prevK.usd, 0) + recUsd };
  const plainModels = {};
  for (const k of Object.keys(byModel)) {
    if (k === '__proto__') continue;
    Object.defineProperty(plainModels, k, { value: byModel[k], enumerable: true, writable: true, configurable: true });
  }
  const nextByDate = {
    ...base.byDate,
    [date]: {
      usd: num(rawPrev.usd, 0) + recUsd, ops: num(rawPrev.ops, 0) + countOp, calls: num(rawPrev.calls, 0) + runs.length, byKind, byModel: plainModels
    }
  };
  const cutoff = shiftDate(today, -(Math.max(1, maxDays) - 1));
  for (const k of Object.keys(nextByDate)) if (k < cutoff) delete nextByDate[k];
  return { v: 1, seeded: true, byDate: nextByDate };
}

function accumulateMonthUsage(byDate, monthPrefix) {
  const kindTotals = Object.create(null), modelTotals = Object.create(null);
  let usd = 0, ops = 0, calls = 0;
  for (const [d, day] of Object.entries(byDate)) {
    if (!d.startsWith(monthPrefix) || !isPlainObj(day)) continue;
    usd += num(day.usd, 0); ops += num(day.ops, 0); calls += num(day.calls, 0);
    for (const [k, v] of Object.entries(isPlainObj(day.byKind) ? day.byKind : {})) {
      if (!isPlainObj(v)) continue;
      const cur = kindTotals[k] || { ops: 0, usd: 0 };
      kindTotals[k] = { ops: cur.ops + num(v.ops, 0), usd: cur.usd + num(v.usd, 0) };
    }
    for (const [m, v] of Object.entries(isPlainObj(day.byModel) ? day.byModel : {})) {
      if (!isPlainObj(v)) continue;
      const cur = modelTotals[m] || { calls: 0, ok: 0, okMs: 0, usd: 0 };
      modelTotals[m] = {
        calls: cur.calls + num(v.calls, 0), ok: cur.ok + num(v.ok, 0),
        okMs: cur.okMs + num(v.okMs, 0), usd: cur.usd + num(v.usd, 0)
      };
    }
  }
  return { usd, ops, calls, kindTotals, modelTotals };
}

/**
 * Summarizes the local usage ledger for the API Cost & Free-Quota mini dashboard.
 * Returns Paid metrics (today + current month), Free metrics (today calls + cooldowns), and shared monthly breakdowns. Pure.
 */
function summarizeApiUsage(ledger, { today = todayStr(), tier = 'unknown', fx = null, cooldowns = null, now = Date.now() } = {}) {
  const byDate = isPlainObj(ledger?.byDate) ? ledger.byDate : {};
  const monthPrefix = String(today).slice(0, 7);
  const fxNum = Number(fx?.rate);
  const rate = Number.isFinite(fxNum) && fxNum > 0 ? fxNum : CONFIG.gemini.fx.fallbackTwd;
  const todayDay = ownObj(byDate, today) || {};
  const mTot = accumulateMonthUsage(byDate, monthPrefix);
  const todayByModel = Object.entries(isPlainObj(todayDay.byModel) ? todayDay.byModel : {})
    .filter(([, v]) => isPlainObj(v)).map(([model, v]) => ({ model, calls: num(v.calls, 0) }))
    .filter(x => x.calls > 0).sort((a, b) => b.calls - a.calls || a.model.localeCompare(b.model));
  const activeCooldowns = Object.entries(cooldowns || {})
    .map(([model, until]) => ({ model, until: num(until, 0), remainMin: Math.max(1, Math.ceil((num(until, 0) - now) / 60_000)) }))
    .filter(x => x.until > now).sort((a, b) => a.until - b.until);
  const byKind = USAGE_KINDS.map(kind => {
    const v = mTot.kindTotals[kind] || { ops: 0, usd: 0 };
    return { kind, ops: v.ops, pct: mTot.ops > 0 ? Math.round((v.ops / mTot.ops) * 100) : 0, usd: v.usd, twd: v.usd * rate };
  }).filter(x => x.ops > 0).sort((a, b) => b.ops - a.ops);
  const byModel = Object.entries(mTot.modelTotals).map(([model, v]) => ({
    model, calls: v.calls, ok: v.ok,
    ratePct: v.calls > 0 ? Math.round((v.ok / v.calls) * 100) : 0,
    avgSec: v.ok > 0 ? round1(v.okMs / v.ok / 1000) : null,
    usd: v.usd, twd: v.usd * rate
  })).filter(x => x.calls > 0).sort((a, b) => b.calls - a.calls || a.model.localeCompare(b.model));
  const todayUsd = num(todayDay.usd, 0);
  return {
    tier, month: monthPrefix,
    fx: { rate, sourceDate: fx?.sourceDate || null, live: Boolean(fx?.live), cached: Boolean(fx?.date) },
    today: { usd: todayUsd, twd: todayUsd * rate, ops: num(todayDay.ops, 0), calls: num(todayDay.calls, 0), byModel: todayByModel },
    monthTotals: { usd: mTot.usd, twd: mTot.usd * rate, ops: mTot.ops, calls: mTot.calls },
    activeCooldowns, byKind, byModel
  };
}

/** Pure rule: days since last backup (or first real meal when never backed up) when a backup reminder is due. */
function backupReminderDue({ meals, lastBackup, snoozedUntil, today = todayStr(), backupDays = CONFIG.reminders.backupDays }) {
  const real = (Array.isArray(meals) ? meals : []).filter(m => m && !m.demo);
  if (!real.length) return null;
  if ((snoozedUntil || '') > today) return null;
  const hasLast = DATE_RE.test(lastBackup);
  const since = hasLast ? lastBackup : real.map(m => m.date).sort()[0];
  const n = daysBetween(since, today);
  return n >= backupDays ? { n, never: !hasLast } : null;
}

/** Pure rule: goal-recalculation reminder when latest real weight differs from calc profile by >= recalcKg. */
function recalcReminderDue({ weights, profile, snoozedAt, recalcKg = CONFIG.reminders.recalcKg }) {
  const latest = (Array.isArray(weights) ? weights : []).filter(w => w && !w.demo).at(-1);
  if (!latest || !profile || profile.adaptiveTdee !== null) return null;
  const from = num(profile.weight);
  const far = (a, b) => Math.abs(a - b) >= recalcKg;
  if (!far(latest.weight, from) || (Number.isFinite(snoozedAt) && !far(latest.weight, snoozedAt))) return null;
  return { from: round1(from), to: round1(latest.weight) };
}

