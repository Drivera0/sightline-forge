/**
 * Published lost-person-behaviour distance rings: the distance from the initial planning point within
 * which 25%, 50%, 75% and 95% of found subjects of a category were found. ISRID 1.0 data from Robert
 * Koester, "Lost Person Behavior" (dbS Productions, 2008), temperate mountainous terrain (and one
 * temperate flat row), as published in statute miles. Only a few cited rows are reproduced here.
 *
 * Sources a reader can open and check:
 *  - Hiker rows: Sava, Twardy, Koester & Sonwalkar, "Evaluating Lost Person Behavior Models",
 *    Transactions in GIS 20(1):38-53, 2016, doi:10.1111/tgis.12143, Table 1. The same paper scores the
 *    distance-ring model at 0.78 (95% CI 0.74-0.82) on 376 real ISRID cases, where a uniform map scores 0.
 *  - Other rows: the IGT4SAR toolbox (Ferguson 2012), which reproduces Koester's table and credits him;
 *    dementia rows also in Koester's ICAR 2025 slides.
 *  - Hiker in km: Koester's Lost Person Behavior Instructor Guide (2010) prints 1.1 / 3.1 / 5.8 / 18.3 km.
 */

export const MILE_M = 1609.344;

export const LPB_CATEGORIES = [
  { id: 'hiker', who: 'a hiker', label: 'Hiker', terrain: 'temperate mountainous', miles: [0.7, 1.9, 3.6, 11.3], source: 'Sava et al. 2016, Table 1' },
  { id: 'hiker-flat', who: 'a hiker', label: 'Hiker', terrain: 'temperate flat', miles: [0.4, 1.1, 2.0, 6.1], source: 'Sava et al. 2016, Table 1' },
  { id: 'hunter', who: 'a hunter', label: 'Hunter', terrain: 'temperate mountainous', miles: [0.6, 1.3, 3.0, 10.7], source: 'IGT4SAR (Ferguson 2012)' },
  { id: 'child-4-6', who: 'a child aged 4 to 6', label: 'Child, 4 to 6', terrain: 'temperate mountainous', miles: [0.1, 0.5, 0.9, 2.3], source: 'IGT4SAR (Ferguson 2012)' },
  { id: 'child-7-9', who: 'a child aged 7 to 9', label: 'Child, 7 to 9', terrain: 'temperate mountainous', miles: [0.5, 1.0, 2.0, 7.0], source: 'IGT4SAR (Ferguson 2012)' },
  { id: 'dementia', who: 'a person with dementia', label: 'Person with dementia', terrain: 'temperate mountainous', miles: [0.2, 0.5, 1.2, 5.1], source: 'IGT4SAR (Ferguson 2012); Koester, ICAR 2025' },
  { id: 'despondent', who: 'a despondent person', label: 'Despondent person', terrain: 'temperate mountainous', miles: [0.2, 0.7, 2.0, 13.3], source: 'IGT4SAR (Ferguson 2012)' },
];

export const LPB_CITATION =
  'Koester, R.J. (2008) Lost Person Behavior, dbS Productions (ISRID data), as reproduced in Sava et al. (2016), Transactions in GIS 20(1):38-53, and the IGT4SAR toolbox. Distances published in miles, converted to metres.';

export const LPB_EVIDENCE =
  'Sava et al. (2016) scored their own distance-ring model, built on these figures, at 0.78 (95% CI 0.74-0.82) on 376 real search cases, where a uniform map scores 0 and a perfect one 1. Sightline\'s grid version has not been scored.';

/** The category with this id, or null. */
export const lpbCategory = (id) => LPB_CATEGORIES.find((c) => c.id === id) ?? null;

/** The four ring distances in metres (rounded to the metre) for a category id, or null. */
export function lpbRingsM(id) {
  const c = lpbCategory(id);
  return c ? c.miles.map((mi) => Math.round(mi * MILE_M)) : null;
}

/** "Hiker, temperate mountainous", for a category id, or null. */
export const lpbName = (id) => {
  const c = lpbCategory(id);
  return c ? `${c.label}, ${c.terrain}` : null;
};

/** "distance rings for a hiker in temperate mountainous terrain, from Koester's published ISRID data", for receipts. */
export const lpbBasis = (id) => {
  const c = lpbCategory(id);
  return c ? `distance rings for ${c.who} in ${c.terrain} terrain, from Koester's published ISRID data` : null;
};
