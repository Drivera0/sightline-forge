import { nudgeOverdue } from './backend/nudge.js';
import { releaseAllDueWaves } from './backend/mission.js';

/**
 * Scheduled trigger (hourly): release any drone sweep waves that are due (reads no longer create
 * issues for people who may only view the mission), then remind overdue search teams on their
 * assignment issues.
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
}
