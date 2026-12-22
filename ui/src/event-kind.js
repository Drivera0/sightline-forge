/**
 * Which filter of the compact decision log an event belongs to, from its wording. An event that opens
 * with a detection or report id (D-22 confirmed, R-01 reported) is a review, whatever the decision.
 */
export const eventKind = (what = '') => (/^[DIR]-\d+\b/.test(what) ? 'review' : /^Person (reported )?found/.test(what) ? 'other' : /assign|searched|recall|team|POD|shift/i.test(what) ? 'teams' : 'other');
