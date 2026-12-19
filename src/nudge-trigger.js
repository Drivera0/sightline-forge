import { nudgeOverdue } from './backend/nudge.js';
import { releaseAllDueWaves } from './backend/mission.js';
import { watchAllPlans } from './backend/planwatch.js';

/**
 * Scheduled trigger (hourly): create the issues of any drone sweep waves that are due (every read
 * already counts those waves on the map and in the lists, but only a read that may create issues
 * creates them), then remind overdue search teams on their assignment issues, then check every
 * approved plan (one comment on the affected assignment when the best plan has moved; never a write).
 */
export async function onNudgeSchedule() {
  try {
    await releaseAllDueWaves();
  } catch (e) {
    console.warn(`sweep waves not released: ${e.message}`);
  }
  try {
    const summary = await nudgeOverdue();
    const posted = summary.filter((s) => s.posted).length;
    if (summary.length) console.log(`overdue teams: ${summary.length}, reminders posted: ${posted}`);
  } catch (e) {
    console.warn(`overdue reminders not run: ${e.message}`);
  }
  try {
    const plans = await watchAllPlans();
    const posted = plans.filter((p) => p.posted).length;
    if (plans.length) console.log(`approved plans checked: ${plans.length}, re-plan comments posted: ${posted}`);
  } catch (e) {
    console.warn(`plan watcher not run: ${e.message}`);
  }
}
