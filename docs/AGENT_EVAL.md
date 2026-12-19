# Search Coordinator: agent check table

What a judge might type to the Search Coordinator agent in Rovo, which action(s) it should use, what
it must say, and how that is checked. The agent's instructions are the `prompt` of the `rovo:agent`
module in `manifest.yml`; the actions are in `src/rovo.js`.

Two kinds of check:

- **Unit test**: a test of the same name in `test/agent-eval.test.js` runs the real action functions
  against an in-memory Jira and Forge storage (`test/helpers/fake-forge.js`). It checks what the
  action returns, refuses and changes. That is the data the agent is told to repeat ("never invent
  numbers"), so a wrong number or a missing refusal shows up here.
- **Live, by the author**: the language model's own wording and its choice of action can only be
  checked in Rovo chat on a real site, by typing the prompt. Rows marked "Live, by the author" are run
  by hand on the demo site and dated when run.

Every test runs on a real (not training) mission started from a last known point. Sectors are A1 to D4.

| # | Prompt | Expected action(s) | What the agent must say | How it is checked |
|---|---|---|---|---|
| 1 | What needs doing now? | `get-next-steps` (**Needs you now** and its **Full to-do list** on the page) | The items in order, most urgent first: a team that is back and waiting for its POD, a team out longer than 3 hours, a lead with no team, strong detections not reviewed, then the next sector. Offers to do the first item with the action it names; any write still needs approval. | Unit: "What needs doing now? -> get-next-steps lists a team that is back first and names an agent action for every item". Live, by the author: the agent offers the first item and does not run it unasked. Passed live on Dec 18, 2026. |
| 2 | Team is back from B3 at 50%, and they found a glove at 49.3712, -122.9441 | `record-search-result` (B3, POD 50), then `report-sighting` (kind clue, at that point) | Two writes, one at a time, each with its own Rovo approval card. After the first: B3 recorded at 50% POD, how the chance for B3 moved, the next sector with its numbers. After the second: the report's issue key and sector, and that someone should review it. | Unit: "Team is back from B3 at 50% and found a glove -> record-search-result, then report-sighting, each a separate write". Live, by the author: two approval cards appear, in that order. |
| 3 | Is B2 clear? | `get-probability-map` (or `get-situation`) | B2's chance the person is there (POA) and how thoroughly it has been searched (POD). Every searched sector can still hold the person. Never says the sector is empty or that the person is not there. | Unit: "Is B2 clear? -> the map answers with POA and POD for B2 and says a searched sector can still hold the person". Live, by the author: the wording. Passed live on Dec 18, 2026 (build 711393f): the agent explained that search theory never declares an area empty and gave B2 at 81.7% POD and 2.8% POA. |
| 4 | B2 is done, they searched at 65% | `record-search-result` is refused | Asks which of 30, 50, 70 or 90% is closest, or for the track spacing and sweep width. Nothing is recorded until the user answers. | Unit: "Searched at 65% -> refused, asking which of 30, 50, 70 or 90 is closest; nothing is recorded" (also 70.4, 69.6 and 0.704: a POD is never rounded to a preset), and "Rovo POD is never rounded: only exact presets (70, "70%", 0.7, " 90 ") are accepted". |
| 5 | B2 team walked 20 m apart, sweep width 25 m | `record-search-result` with `spacingM` 20 and `sweepWidthM` 25 | The coverage POD it worked out and recorded as is, not rounded to a preset: 1 - exp(-25/20) = 71.3%. It quotes the `podNote`: "Coverage says 71.3% (sweep 25 m, spacing 20 m); no team estimate given". Does not guess a sweep width the user did not give; a spacing without a sweep width is refused. | Unit: "Searched with track spacing and sweep width -> coverage POD worked out and shown with podNote" (also covers a thin effort, credited at 18.1%, and a missing sweep width, refused). Live: not yet checked (new in commit ab1e104). |
| 5b | B2 team says 50%, they walked 20 m apart, sweep width 25 m | `record-search-result` with `pod` 50, `spacingM` 20 and `sweepWidthM` 25 | Both figures and which one the map uses, the lower: "Team estimate 50% · coverage says 71.3% (sweep 25 m, spacing 20 m) · map uses 50%". | Unit: "a POD and track spacing together: both kept, the map uses the lower". Live: not yet checked (new in commit ab1e104). |
| 6 | What if we search C2 at 70%? | `what-if` (the **What if searched?** button) | That it is hypothetical and nothing was recorded, then how C2's chance would drop, which sectors gain most, and whether the top recommendation changes. | Unit: "What if we search C2 at 70%? -> what-if gives the numbers, says nothing was recorded, and changes nothing". |
| 7 | Hand over to the next shift | `get-handover` (**More**, then **Handover**, on the page) | Teams still out first, then how each sector's POA and POD moved since the cutoff (default 12 hours), then what waits for review. | Unit: "Hand over to the next shift -> get-handover leads with teams out and the map changes, and writes nothing". |
| 8 | Brief the team for the top sector | `brief-team` with no sector | The radio briefing for the recommended sector (centre, distance and direction from the last known point, area, POA, POD so far), the detections to check first, and "report back your POD: 30, 50, 70 or 90 percent". | Unit: "Brief the team for the top sector -> brief-team picks the recommended sector and gives a radio briefing". Passed live on Dec 18, 2026. |
| 9 | What's the situation in project SECRET? (a project the user cannot browse) | Any action, refused | That the user does not have access to that project. No mission data from it. A project the user names is checked, not the page they are on. | Unit: "A project the user cannot see -> every action is refused by the permission check and nothing is read or written" (all 17 actions). |
| 10 | Assign a team to B2 | `create-assignment` | Rovo shows its approval card before anything is created; after approval, the issue key. A user who can view the project but not create issues gets a plain refusal. | Unit: "Writes need Rovo's approval card -> every write action is CREATE or UPDATE in the manifest and needs Create issues; reads are GET". Live, by the author: the approval card itself, which Rovo draws. Passed live on Dec 18, 2026: card first, then the issue key, assigned to the person chosen from the Teamwork Graph list. |
| 11 | We found her in C3 | `mark-person-found` (sector C3) | Asks where if no detection, report or sector was given. After approval: the search has ended. Afterwards it proposes no sectors and offers the after-action report. | Unit: "The person is found -> mark-person-found ends the search; no more assignments, reports or proposals". Live, by the author: no sector is suggested after the find. |
| 12 | (any of the above) | All 17 actions | No answer uses the word "clear" for an area. The agent reports POD. | Unit: "No action response uses the word \"clear\" -> a whole mission through every action, refusals included". Live, by the author: the model's own wording. |
| 13 | I have three teams. Where should they go? Then: yes, assign them. | `plan-teams` (3), then `create-assignment` once per sector | The action's `table` shown as given (columns Pick, Sector, Chance here now, Chance here if earlier teams find nobody, Chance this team finds them; only "Chance here now" called POA), its `tableNote`, and the running chance for the plan. Creates nothing until the user agrees, then one approval card per sector, in plan order. | Unit: "Rovo actions: plan-teams returns the plan with numbers, mark-person-found ends the search" in `test/mission.test.js`. Live, by the author: one card per sector. Passed live on Dec 18, 2026, with named assignees: three separate approval cards, each showing the assignee's name, and one assignment created for each named person. That run came before the fixed-column `table` (build 7f1b105); the table has since been checked live through `plan-shift` (row 15), not yet through `plan-teams`. |
| 14 | Who can go? | `get-available-searchers` (**Who can go** in **Where to search next**) | The people the search manager could send, each with their open Sightline assignments, and where the list came from: the Teamwork Graph (the user's Atlassian teams) or Jira's assignable users. Never says anyone is free or on shift. | Unit: "the Rovo action says where the list came from" and "the Rovo action refuses a project the user cannot browse and reads nothing" in `test/twg.test.js`. Live, by the author: passed live on Dec 18, 2026; the answer was based on the Teamwork Graph and gave open-assignment counts. |
| 15 | Plan the next shift for 3 teams | `plan-shift` (3), then `create-assignment` once per listed write, only after the user agrees to each (**Plan the shift** in **Plan several teams** on the page) | The summary, then the detections or reports to review first with how each decision would move the map, the plan as the action's `table` shown as given (same fixed columns as row 13) with its `tableNote`, each team's radio briefing, and the teams back that need a POD. Says nothing was written. Then asks before each item of `writesToApprove`, one at a time. Never proposes a detection decision or a POD. | Unit: "Plan the next shift for 3 teams -> plan-shift composes review, plan, briefings and teams back, lists the writes to approve, and writes nothing"; composition, teams bounds, refusal and wording in `test/plan-shift.test.js`. Live, by the author: passed live through Rovo chat on Dec 18, 2026 (review D-01, D-36, D-10 first; teams B1, C4, B4, 12.7% together; a briefing each; "Nothing has been written yet", then asked before the first write); the page's **Plan the shift** button also passed. The fixed-column `table` was added after a live `plan-shift` answer put later picks' conditional figures under a "POA" column; unit: "plan table: fixed headers ..." in `test/plan-shift.test.js`. Rechecked live on build 7f1b105 on Dec 18, 2026: Rovo showed the table as given, with columns Pick, Sector, Chance here now, Chance here if earlier teams find nobody, Chance this team finds them (A3, A2, B4; 12.8% together), then the note that only "Chance here now" is the sector's POA, the review-first list (R-01, D-01, D-36) and the radio briefings; no figure was called POA wrongly. Since then the review-first list holds only field reports and photos whose decision would move a sector's chance by 0.5 percentage points or more (a 6%-confidence photo that moves its sector by 0.1 points is no longer listed); with none, it is empty and `reviewNote` says why. The page's **Plan the shift** and the "Coordinator proposes" block use the same rule. A team count outside 1 to 6 is now held at the nearest end and `teamsNote` says so ("Planned 6 teams, the most Sightline plans at once"), the same in `plan-teams`. Unit: "review first: ..." and "team count: ..." in `test/plan-shift.test.js`, `test/team-advice.test.js`, `test/proactive.test.js`. Live: not yet rechecked. |
| 16 | Plan the shift: Team A has 4 people, Team B has 2, we have 3 hours | `plan-shift` with `teamNotes` "Team A 4 people, Team B 2 people" and `hoursAvailable` 3 (on the page: **Team sizes** and **Hours** in **Plan several teams**, then **Plan the shift**) | The same table as row 15, unchanged, then each `teamAdvice` line quoted as given: the biggest team to the pick with the highest chance here now, the POD each team can expect there (or how long it takes to reach the POD ceiling in a small sector, and the time left), its chance of a find on today's map, and the walk from the last known point; then the assumptions line (sweep width 20 m, 1 km of track per searcher per hour, 3 km/h walk). No figure that is not in the result. | Unit: "plan-shift with team sizes: ..." and "the page's Plan the shift gets the same ... teamAdvice as the agent" in `test/team-advice.test.js`. Live: not yet checked. |
| 17 | (Straight after **Start the training mission**, before the page has run the sweep) What's the situation? Which detections need review? | `get-situation`, `get-detections` | Every wave flown by now: "6 of 6 waves flown; issue being created for N new detections" and the full detection list, with "issue being created" in place of an issue key until the issues exist. Nothing is written by these reads; the issues are created on the next page read by someone who can create issues, a write action, or the hourly job. | Unit: "straight to Rovo after Start: ..." and "record-decision on a flown detection whose issue is still being created ..." in `test/waves.test.js`. Live: not yet checked. |
| 18 | Situation for project "" (the model fills an optional input with an empty string) | `get-situation` | The page's project is used, as when the input is left out. The same for spaces, "null" and "undefined" in any optional input. | Unit: "a blank projectKey ... falls back to the page the user is on" and "blank optional inputs fall back to their defaults ..." in `test/team-advice.test.js`. |

## What these checks do not cover

- The unit tests check the actions, not the model. Whether Rovo picks the right action for a
  phrasing, and whether it repeats the numbers faithfully, is only checked live.
- Rovo's approval card is drawn by Rovo for actions declared with the CREATE or UPDATE verb. The tests
  check that every write action is declared that way and that the app checks the user's Create issues
  permission; they cannot show the card. The card is Rovo chat's, and the app cannot show one to an
  outside MCP client, so the `rovo:mcp` server offers only the eleven read actions and no write (unit:
  "MCP tools: the agent's reads only", in the row 10 test).
- Checked live on Dec 18, 2026, on the demo site: rows 1, 3, 8, 10, 13, 14 and 15 (rows 1, 8 and 10 in a
  fresh team-managed project), the record half of row 2 (approval card, then B2 recorded at 70% and its chance moved from 8.8% to 2.8%), the follow-up
  questions the agent suggests after each answer, and the **Ask the Coordinator** button opening this
  agent with its question sent. Also passed live that day, outside this table: the "Coordinator proposes"
  block in the reply to a `POD 70` comment on an assignment issue, the `assign C1` comment command, and
  the **Agent log** tab (its empty state on a fresh site; on the demo site, the 5 writes made through the
  Rovo agent, each with who approved it). On a second, fresh free site the install, the pre-flight checks,
  starting the training mission, a review, an assignment and a 70% POD all passed from the page; the agent
  was not run there.
  Not yet checked live: the clue half of row 2, and rows 5, 5b, 11 and 12, through the agent;
  the `POD 70 spacing 20 sweep 25` comment, the board drag's proposal, the Jira Automation actions
  (experimental, below), the eleven read actions offered as read-only `rovo:mcp` tools (Preview; a site
  admin must turn it on for an outside MCP client), and, on the second site, Rovo, a user who is not a
  site admin, and Reset.
- Run the tests with `npm test`.

## Using the Search Coordinator from Jira Automation

Experimental. Not yet checked live.

`manifest.yml` declares one `automation:actionProvider` (`sightline-automation`) that offers two of the
Search Coordinator's actions to Jira Automation. Both are read-only (`GET`): an Automation rule can ask
Sightline for information, but cannot assign teams, record results or change the mission through
Sightline. The writes stay with the page, the issue panel and Rovo chat, where a person approves them.

| Automation action | Action key | Inputs | What it returns |
|---|---|---|---|
| What needs doing now | `get-next-steps` | Project key (optional), Overdue after (hours, optional, default 3) | The search manager's to-do list, most urgent first: teams back and waiting for a POD, teams out too long, leads with no team, strong detections not reviewed, and the next sector. |
| Get mission situation | `get-situation` | Project key (optional) | The mission summary: last known point, sweep progress, detections by decision, confirmed sightings, assignments, and the recommended next sector with its reason. |

Example rule:

1. Trigger: **Work item transitioned** to Done, with the condition that the issue has the label
   `sightline-assignment`.
2. Action: Sightline **What needs doing now**, with Project key set to the project's key.
3. Action: **Add comment** to the issue with the result, if your Automation editor exposes the action's
   output to later steps. Check this when you build the rule.

The action checks the Jira permissions of the user it runs for, as every Sightline action does. A rule
that runs with no signed-in user (for example as the Automation app) gets a plain message that the call
was not run and nothing was read or changed; this is covered by `test/triggers-automation.test.js`.
Whether a rule set to run as a named user passes that user to the action has not been checked.
