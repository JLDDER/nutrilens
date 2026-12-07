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
  const rawBmi = computeBmi(s.weight, s.height), bmi = round1(rawBmi);
  const bf = validBodyFatPct(s.bodyFatPct);
  if (bf !== null) {
    const rawLbm = s.weight * (1 - bf / 100);
    const bmr = 370 + 21.6 * rawLbm;
    const proteinRefWeight = round1(Math.min(s.weight, rawLbm / LBM_REF_DIVISOR));
    return { rawBmi, bmi, lbm: round1(rawLbm), bmr, bmrMethod: 'katch', proteinRefWeight, proteinBasis: 'lbm' };
  }
  const bmr = 10 * s.weight + 6.25 * s.height - 5 * s.age + (s.gender === 'female' ? -161 : 5);
  if (rawBmi > BMI_ADJ_THRESHOLD) {
    const ibw = BMI_IBW_REF * ((s.height / 100) ** 2);
    const adjWeight = ibw + 0.25 * (s.weight - ibw);
    return { rawBmi, bmi, lbm: null, bmr, bmrMethod: 'mifflin', proteinRefWeight: round1(Math.min(s.weight, adjWeight)), proteinBasis: 'adj' };
  }
  return { rawBmi, bmi, lbm: null, bmr, bmrMethod: 'mifflin', proteinRefWeight: round1(s.weight), proteinBasis: 'bw' };
}

/**
 * Katch-McArdle (when body fat % is provided) or Mifflin-St Jeor BMR → TDEE → deficit target,
 * then protein by reference weight (body weight, LBM-scaled, or high-BMI adjusted body weight),
 * fat by share of target calories and carbs as the remainder (or direct custom macros when goalMode is 'custom').
 * Intermediate values are whole numbers so the step-by-step explanation adds up exactly.
 */
function computeMacros(s) {
  const basis = computeBodyBasis(s);
  const tdeeRaw = basis.bmr * s.activity;
  const bmr = Math.round(basis.bmr), tdee = Math.round(tdeeRaw);
  const fatFloorG = Math.max(FAT_FLOOR_MIN_G, Math.round((basis.proteinRefWeight || s.weight) * FAT_FLOOR_G_KG));
  const custom = s.goalMode === 'custom' && s.customGoals && typeof s.customGoals === 'object' ? s.customGoals : null;
  if (custom) {
    const pG = Math.max(0, Math.round(num(custom.p))), cG = Math.max(0, Math.round(num(custom.c))), fG = Math.max(0, Math.round(num(custom.f)));
    const pKcal = pG * KCAL_PER_G.p, cKcal = cG * KCAL_PER_G.c, fKcal = fG * KCAL_PER_G.f;
    const target = Math.max(0, Math.round(num(custom.cal, pKcal + cKcal + fKcal)));
    const pShare = target > 0 ? Math.round((pKcal / target) * 100) : 0;
    const fShare = target > 0 ? Math.round((fKcal / target) * 100) : 0;
    return {
      bmr, tdee, target, bmi: basis.bmi, lbm: basis.lbm, bmrMethod: basis.bmrMethod,
      proteinRefWeight: basis.proteinRefWeight, proteinBasis: basis.proteinBasis,
      fatFloorG, lowFat: fG < fatFloorG, overflow: target <= 0 || pKcal + fKcal > target,
      underweightCut: basis.rawBmi > 0 && basis.rawBmi < BMI_UNDERWEIGHT && target < tdee,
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
    bmr, tdee, target, bmi: basis.bmi, lbm: basis.lbm, bmrMethod: basis.bmrMethod,
    proteinRefWeight: basis.proteinRefWeight, proteinBasis: basis.proteinBasis,
    fatFloorG, lowFat: fG < fatFloorG, overflow: pKcal + fKcal > target,
    underweightCut: basis.rawBmi > 0 && basis.rawBmi < BMI_UNDERWEIGHT && s.deficit > 0,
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
    nearWeek: pick.age >= minNear && pick.age <= maxNear
  };
}

/** Latest weight minus the last entry `days`..`maxAgeDays` days earlier; null when none falls in that window. */
function weightChange(list, days = 7, maxAgeDays = Math.max(days * 2, 14)) {
  const d = weightChangeDetail(list, days, maxAgeDays);
  return d && d.days >= days && d.days <= maxAgeDays ? d.delta : null;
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
function mealFromFavorite(fav, date, time) {
  const items = Array.isArray(fav.items) && fav.items.length ? fav.items.map(sanitizeItem)
    : [{ name: fav.name, weight: 350, cal: fav.cal, p: fav.p, c: fav.c, f: fav.f }];   // legacy favorites have no item list
  return {
    id: uid(), date, time, name: fav.name, angleCount: 0, reasoning: fav.reasoning || '',
    cal: fav.cal, p: fav.p, c: fav.c, f: fav.f, items, favId: fav.id
  };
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
