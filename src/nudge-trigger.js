import { nudgeOverdue } from './backend/nudge.js';

/** Scheduled trigger (hourly): remind overdue search teams on their assignment issues. */
export async function onNudgeSchedule() {
  try {
    const summary = await nudgeOverdue();
    const posted = summary.filter((s) => s.posted).length;
    if (summary.length) console.log(`overdue teams: ${summary.length}, reminders posted: ${posted}`);
  } catch (e) {
    console.warn(`overdue reminders not run: ${e.message}`);
  }
}
