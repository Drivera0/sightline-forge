# Sightline for Jira: search mission control

Sightline turns a search for a missing person into Jira work. Drone detections and field reports become
issues, every decision is logged on the issue it changed, and a probability map shows where the person
most likely is and how thoroughly each sector has been searched. A Rovo agent, the Search Coordinator,
reads the live mission and proposes where to send teams; in Rovo chat a person approves each write first.

Sightline never says nobody is in an area. It reports how well each area was searched (probability of
detection, POD), because a sector searched once at 60% still holds the person 40% of the time.

Built on Atlassian Forge for Codegeist 2026. Category: Apps for Specialized Industries. Bonus: Best Agents.

## Judge quick start (about 3 minutes)

Requires a site with Rovo enabled for step 4; everything else works without Rovo.

You need a Jira site where you can install apps, and any project where you can create and delete
issues. Every number in the five steps is checked by `test/demo-replay.test.js`, which runs them
against an in-memory Jira; a number that can vary is written "e.g.". Wording in quotation marks is what
the page shows. Review only D-22 during these five steps.

The story: a drone photo shows a likely person in C3, so one team goes to check that lead. A second
team searches the best of the other sectors, B2, and finds nobody, and the map moves. The agent sends
a third team. Then the first team finds the person at the lead.

1. **Install and start.** Install with the installation link in the Devpost entry and pick your site.
   Open any project and choose **Sightline mission** in the project's tab bar (or under **More**). If
   Jira asks you to allow access, allow it; do this once before using the Rovo agent too. Click **Start
   the training mission**.
   - Expect: a "Drone sweep in progress" bar, then 36 detections arriving as Jira issues in 6 waves
     within about a minute, each labelled `sightline-training`, on a map of 16 sectors. No real person
     is missing.
2. **Review a photo.** Wait until the sweep bar is gone. The top item in **Review** is D-22, at 82%
   detector confidence. Click **Person** (or click inside the page, then press **P**).
   - Expect: "Training check: D-22 is a labelled person in the dataset. Your call matches." The
     **Review** chip reads "Score 1/1". The issue has a comment with your name. **Where to search
     next** now puts D-22's sector, C3, first, because a confirmed sighting goes first.
   - Click **Assign a team to C3**. This team goes to check the lead.
3. **A search that finds nobody.** **Where to search next** now names B2, the best sector without a
   team. Click **Assign a team to B2**. Click B2 on the **Search map**; under "Team back? How
   thoroughly did they search:" click **70%**.
   - Expect: B2's chance drops (e.g. from 7.8% to 2.5%), every other sector's chance rises, C3's
     included, and the recommendation moves to B3. For a few seconds **Where to search next** shows
     "Nobody found in B2 at 70%: ...". The B2 assignment moves to done and its comment says the map
     moved probability to other sectors.
   - Optional, before clicking 70%: click **From spacing…**, enter spacing 20 and sweep width 25. The
     panel shows "Coverage 1.25 → POD 71%". Then click **70%**: the map uses the lower figure, 70%.
4. **Ask the agent (Rovo).** Click **Ask the Coordinator: what needs doing now?** (or open Rovo chat,
   choose **Search Coordinator** and ask "What needs doing now?").
   - Expect: a short to-do list: strong detections not reviewed yet, starting with D-07, and the next
     sector to search, B3, with its numbers (POA, POD so far, and a team's chance of a find).
   - Then type "Assign a team to B3" and confirm Rovo's approval card.
   - Expect: nothing is written before you confirm. Then a "Search sector B3" issue, assigned to you
     and in progress; the mission page shows the team within about 10 seconds.
   - Without Rovo: click **Assign a team to B3** on the page. Same result.
5. **Person found and the report.** Click **Person found**, choose D-22, click **Mark person found**.
   Then click **Write after-action report** on the banner and open the issue it links to.
   - Expect: a banner "Person found in sector C3" with the time from mission start. The clock next to
     the mission name stops at "Found after ...". No more teams can be assigned. The banner offers
     **Recall 2 teams** (C3 and B3).
   - The report has eight sections: Outcome, Summary, Sectors, Confirmed sightings and credible leads,
     Training score: the review against the dataset labels, Decision log, Agent accountability, Method
     and limits. The sector table has a row for each of the 16 sectors. It says "Drone sweep: 6 of 6
     waves flown." and "Correct decisions" 1 of 1. Every log entry has a name and a time.

**Clean up:** open **More** at the top, click **Reset mission**, then **Delete and reset**. Every
`sightline-training` issue is deleted, with the mission's stored state.

### Also try

Do these before step 5 (Person found ends the search), or after a reset and a fresh start. Their
numbers depend on what you did before, so none is given.

- **Plan several teams.** In **Where to search next**, open **Plan several teams**, keep **3**, click
  **Plan 3 teams**, then **Assign all 3**. Each pick assumes the teams before it find nobody; sectors
  with a team out are skipped. In Rovo, "I have three teams, where should they go?" gives the same
  plan, and each assignment it creates shows its own approval card.
- **Who can go.** Open **Who can go** in **Where to search next**, or ask the agent "Who can go?". The
  list comes from your Atlassian teams in the Teamwork Graph, or from Jira's assignable users, and
  says which.
- **A result through the agent.** In Rovo, type "Team 3 is back from B3, searched at 50%" and confirm
  the approval card. B3's assignment moves to done and B3's chance drops. Without Rovo: click B3 on
  the map, then **50%**.
- **Report from the field by comment.** On an open "Search sector" issue (in the browser or the Jira
  mobile app), add the comment `POD 70`. Usually within a minute: one comment starting "Sightline
  reply:" with the sector's chance before and now and the next sector; the issue moves to done.
  `POD 70 spacing 20 sweep 25` also works and adds the line "Team estimate 70% · coverage says 71.3%
  (sweep 25 m, spacing 20 m) · map uses 70%".
- **Plain words.** Comment on an open "Search sector" issue, for example "back from C2, covered it
  pretty well, maybe 70 percent". Expect a reply starting "Sightline read this as:" that records
  nothing yet, then reply `confirm` to record it. This uses Forge LLMs; if the app's LLM quota is used
  up the comment gets no answer, and the `POD 70` command always works. Checked live on Dec 18, 2026
  in a fresh team-managed project: the reply came within a minute and "confirm" recorded the search
  and filed the clue.
- **The board.** Drag an open assignment's card to Done. Within about a minute the status line shows
  "(1 back, result needed)" and **Needs you now** asks for that team's POD. The map does not move
  until a POD is recorded.
- **Insights.** Click the **Review** chip: the **Training score** tab shows "1 of 1 correct" after
  step 2, with reference marks at 59% precision and 68% recall. **Does re-ranking help?** compares
  strategies on this mission's starting map.

The same test checks the simulation numbers in "Does the recommendation help?" below: 5, 7 and 11 teams
to reach a 50% chance when the person stayed close, and 15, 15 and 15 with a flat starting map.

If something looks stuck, reload the page. If the sweep pauses, the page shows a **Resume sweep** button.

Also on the page:

- The line under the mission name: how many items wait for review, teams out (and back with no
  result), leads to verify, and how much has been searched so far. Each count jumps to its place.
- **Needs you now**: up to three things to act on, each with its button, and **Full to-do list**.
- **Report a sighting or clue** (click the map to place it, add a note, **File report**; it goes to the
  front of the review queue, where the answers are **Credible lead**, **Not credible** and **Unsure**).
- The map layer switch **Where they may be** / **What was searched**.
- **Mission record**, with three tabs: **Sectors**, **Detections and reports** and **Decision log**.
- **Insights**, with **Training score** (training only) and **Does re-ranking help?**.
- **More** at the top: **Handover**, **Export map**, **Import detections** (real missions),
  **Write after-action report**, and **Reset mission** or **End mission**.
- **Quick start**, a checklist strip that ticks each step as you do it, and **Shortcuts ?** in
  **Review**, which lists the keys.

**A real mission instead of the replay:** on the start screen click **Start a real mission**, enter a
mission name, the last known point, a search radius (250 to 5000 m) and a typical travel distance, then
click **Start real mission**. Sightline builds a 40 × 40 cell map in 16 sectors around that point. Real
missions are labelled `sightline-mission`. **More** then offers **End mission**: it keeps every issue
as the record and removes the map, and only the person who started the mission can use it.

The panel on an issue from an ended mission says so instead of showing stale numbers.

## Why this exists

When someone is lost in the backcountry, a volunteer search team's manager has to decide where to send
the next team with whatever they know: drone photos someone has to look at, field reports arriving by radio,
and which sectors have already been walked and how carefully. That record is often spread across map
tools, paper ICS forms, radio logs and spreadsheets. The probability math that says where to look next has
been standard in search theory since Koopman's work in the 1940s; Sightline keeps it up to date from the
record as results come in.

**Why not CalTopo, SARTopo or D4H?** Search teams already plan on maps in tools like CalTopo and SARTopo, and many track people and equipment in D4H. Sightline is not a replacement map. It adds the record behind the map: a review queue for drone detections, each decision and each team's POD tied to a Jira issue with an owner and a time, and a probability map recomputed from that record after every result, so "where next" always reflects what the team has actually reported. A team can keep its own map tool and use Sightline as mission control for the decisions.

Many volunteer search groups are run as nonprofits or societies, and Atlassian runs a programme for
eligible nonprofits, so mission control can live in a tool the team may already use for its other work. North Shore Rescue in
British Columbia is the motivating example; it is not a partner and has not used this app.

## What it does

| Piece | What happens in Jira |
|---|---|
| Detections | Each drone detection is a Jira task with the photo crop attached, its id, sector and mission kind in an issue property, and the labels `sightline` and `sightline-detection`. |
| Review | Person / Not a person / Unsure from the page's **Review** card (buttons or the P, N, U keys), the issue panel or the agent. Each decision adds a comment saying who decided and the effect on the map, sets a decision label, and moves the issue in the project's workflow: confirmed and dismissed go to a done status, unsure to an in-progress status. A decision made through the agent says so in the comment. |
| Map furniture and review impact | The map has distance rings from the last known point, a scale bar and a north arrow, so a real mission on a plain grid still reads as a map. The review card says what each call does before it is made: "Not a person moves B3 from 13% to 9.8%", computed with the same update the map applies. |
| POD from effort (coverage cross-check) | Next to the 30/50/70/90 buttons, **From spacing…** takes the track spacing and an effective sweep width in metres and gives the coverage POD = 1 − e^(−W/S) (Koopman's random-search formula), held at the mission's 95% POD cap. With the effort alone, the map uses the coverage POD as worked out, not rounded to a preset: 20 m spacing with a 25 m sweep width is 71.3%. With both a team estimate and the effort, the map uses the lower of the two, and both are kept. The page, the issue panel, the decision log and the after-action report show the line, for example "Team estimate 70% · coverage says 71.3% (sweep 25 m, spacing 20 m) · map uses 70%" (the page rounds to whole percent). The agent and field comments accept the same numbers. The sweep width is the team's own estimate for the terrain and subject; Sightline never guesses it. |
| Does re-ranking help? | A tab of the **Insights** card compares, exactly on this mission's own starting map, sending each team to the top sector of the updated map against a plan ranked once and a sweep in grid order: the chance of a find after each team and the teams needed to reach 50%. It says plainly that the ranking rule is textbook and that this is a simulation, not field evidence. |
| Comments by the person | Review and search-result comments are posted as the person who made the call, so Jira's activity shows them as the author. Where Forge cannot act as them (no consent yet, or an automation trigger) the app posts the comment with their name in the text. |
| Distance rings | When starting a real mission, a search manager can enter the distances from the last known point within which 25%, 50%, 75% and 95% of subjects of this kind are found, from their own lost-person-behaviour reference. The starting map then puts those shares of the mapped probability inside each ring, spread evenly by area within each band. Sightline ships no lost-person statistics; the numbers are the manager's. |
| Quick start | A checklist on the mission page walks a first-time user through review, assign, record a search, plan several teams, ask the agent, person found and the report, ticking each step as it happens. The Rovo step ticks once the Search Coordinator agent has been asked for next steps or the situation (or **Full to-do list** under **Needs you now** was opened), and planning several teams stays ticked after a reload. It can be hidden. |
| Review impact for the agent | The agent's detection list carries the same "Not a person moves B3 from 13% to 9.8%" line as the review card, and can order the backlog by that impact. |
| Pre-flight check | The start screen checks, on your own site, that you can browse, create and transition issues, that the project has an issue type the app can use, and that it has a Done status, and gives one plain fix for anything missing before you start. |
| Overdue reminders | Every hour Sightline checks each active mission. A team out longer than 3 hours with no search result gets one comment on its assignment issue asking the search manager to check in by radio and record the POD: at most one every 3 hours, and none once the person is found. The same hourly job releases any training sweep waves that fell due while nobody had the page open. |
| Sample real mission | One click on the start screen starts a real (not training) mission at a public trailhead and imports 8 sample detections from a CSV through the same import path a team would use. No real person is missing. |
| Agent accountability | The after-action report counts the recorded actions by the channel they came through: the Sightline page, field team comments on Jira issues, and the Rovo agent. It counts the agent's actions by kind and names the person who approved each in Rovo. Its decision log marks an entry "(from a field team comment)" or "(through the Rovo agent)"; the page's **Decision log** shows the same marks. |
| GeoJSON in as well as out | In **Import detections**, paste or choose a GeoJSON export from CalTopo, SARTopo or a GIS tool. Markers with a confidence become detections to review, other markers become clue reports, and tracks and areas stay in the map tool (up to 50 points at a time). |
| Field reports from the Jira mobile app | Forge panels do not show in the Jira mobile app, but comments do. A team comments on its assignment issue with "POD 70" (or "searched 70%"), "spacing 20 sweep 25", "POD 70 spacing 20 sweep 25" (both; the map uses the lower), "clue 49.3712,-122.9441 glove by the creek" or "sighting 49.37 -122.94 what was seen"; on other issues the line starts with "sightline" or "#sl". Sightline records the search or files the report as that person and answers with one comment, the only comment it adds for that field report: how the sector's chance moved and the next recommended sector. A POD other than 30, 50, 70 or 90 gets help, never a rounded value. Only someone who may change the mission (Create issues and Transition issues in the project) can record a result; anyone else gets a reply that nothing was recorded. A comment on an issue from an earlier mission in the project is refused the same way. Ordinary comments that do not start with a command are left alone. A comment delivered twice is recorded once, and comments written by apps, Sightline's own included, are ignored. |
| Field reports in plain words | A comment on an open assignment issue with no command, such as "back from B2, covered it pretty well, maybe 70 percent, found a glove at 49.371 -122.944", is read by a language model (Claude, through the Forge LLMs `llm` module; the cheapest Haiku model the site offers). Sightline records nothing yet. It replies "Sightline read this as: ... Reply "confirm" to record it, or correct it with a command like POD 70." A reply of "confirm" from someone who may change the mission records it through the same paths as the commands. A POD, spacing or coordinate that is not written in the comment is dropped, so the model cannot add a number. A POD other than 30, 50, 70 or 90 is not read as a POD. A comment never marks the person found; the reply points to **Person found** instead. The model is only asked when the comment looks like a report, the author may change the mission and the issue belongs to the mission running now, at most once a minute per issue. A reading expires after 6 hours. If the model fails, times out or is out of quota, the comment is left alone, as before. |
| Reusable search-theory skill and Automation actions | A `rovo:skill` (skills/search-theory/SKILL.md) teaches any Rovo agent the rules this app follows: POA, POD and POS, POD from track spacing and sweep width, and reporting how well an area was searched, never a verdict that nobody is there. **What needs doing now** and **Situation** are also offered as Jira Automation actions. |
| Who can go | **Who can go**, a fold in **Where to search next**, and the agent's **get-available-searchers** list the people the search manager could send, with how many open Sightline assignments each has. The list comes from the user's Atlassian teams in the Teamwork Graph; when the graph is not available it comes from Jira's assignable users, and the fold says which. App accounts and accounts named as bots (such as "Automation bot") are left out. The counts reload by themselves after assignments change. The agent can give an assignment to a named person from this list. It never says someone is free or on shift. |
| Handover | **Handover**, in the **More** menu, shows the next search manager what happened in the last 2, 6, 12 or 24 hours, which sectors moved and by how much, which teams are still out, and what waits for review. |
| Export map | **Export map**, in the **More** menu, gives the mission as GeoJSON: every sector as a polygon with its POA, POD so far and assignment issue, the last known point, detections and reports, and where the person was found. It loads into CalTopo, SARTopo or any GIS tool, so the numbers sit next to the team's own map. Built in the page; nothing is sent anywhere. |
| Import detections | On a real mission, **Import detections** takes the output of any person detector, pasted as CSV (lat, lon, confidence, note) or JSON, up to 50 at a time. Each becomes a detection issue reviewed like a drone detection; dismissing one credits its cell at the review POD. Rows outside the map or without valid numbers are skipped with the line and reason. |
| Field reports | Sightings and clues become issues, placed by clicking the map or typing coordinates. A credible lead puts its sector first; a dismissed report gives no search credit, because nobody searched there. |
| Assignments | "Search sector B2" is an ordinary Jira task with the sector's centre, area and the reason it was chosen. It is assigned to the person who created it, moved to in progress, and linked to the undecided detections and reports in its sector (up to 10). Its description carries a team briefing in the fields of an ICS 204 assignment list: sector and location, area, work assignment, probability when assigned, special instructions and how to report back. Recording the team's POD (30%, 50%, 70% or 90%) from the sector panel under the map, or from the issue panel, updates the map and moves the issue to done. If someone moves the assignment to done in Jira itself, Sightline comments on it, marks the team as back and asks for the POD; the map does not change until the POD is recorded. A sector can be searched again; its earlier searches stay on the map and in the log. |
| Plan for several teams | **Plan N teams** (2, 3 or 4 on the page) picks the best sector, assumes that team finds nobody, re-ranks and picks again. It shows each team's chance of a find and the running chance for the plan, to one decimal place. **Assign all N** creates the assignments. Sectors with a team out are skipped and a sector with a confirmed lead goes first. |
| Probability map | A pre-rendered basemap image (training mission) or a plain grid, a canvas heat layer with one pixel per cell of the 40 × 40 grid, and an overlay with sector lines, detections (dots), reports (diamonds) and the last known point. Two layers: where the person may be, and what was searched. |
| Recommendations | **Where to search next** ranks sectors by probability of success (POS = POA × team POD, with team POD 60%) and shows the top sector with its numbers and two alternatives. Confirmed people and credible leads come first until a team has searched that sector. |
| Person found | **Person found** ends the search. It records who marked it, the sector, the detection or report that led there, the time from mission start, the number of teams sent and the search effort so far. After that no assignments or reports can be created and the drone sweep stops. |
| Training score | In the training mission every drone detection carries its HERIDAL label (whether it overlaps a labelled person), matched when the bundle is built. The label stays on the server until someone decides; then the page says at once whether the call matches, the detections table shows the label, and the **Training score** tab of the **Insights** card gives correct decisions, people missed, false alarms, precision and recall next to a published human reference (about 59% precision and 68% recall for an average person searching whole photos by eye, as quoted by Pyrrö, Naseri and Jung 2021, arXiv:2111.09406). Recall covers only the people the detector flagged for review; the bundle does not record people it never flagged, so this is not end-to-end recall. The detector's own recall on the HERIDAL test set was about 86%, measured on the public Zenodo copy of HERIDAL, whose train/test split has been reported to leak (arXiv 2611.20127), so treat that figure as an upper bound. The after-action report includes the score. The score counts each detection's first Person or Not a person call; a call changed after the label shows stays on the record and is counted separately as changed, so it cannot raise the score. |
| After-action report | A Jira issue with the outcome (found or still open), a summary, a sector table, confirmed leads, the training score (training only), the last 60 log entries with who and when, and the method and its limits. |
| Live page | While the page is open and idle it checks the mission every 10 seconds, so a change made elsewhere (a Rovo approval, an assignment moved to done on the board, a teammate's review) shows up with the map moving and a note saying what changed. When a team's result is recorded (on the page, in Rovo or by a field comment), **Where to search next** says for a few seconds "Nobody found in B2 at 70%: B2 now ..., next best ...". |
| Mission page layout | The header holds the mission name, a mission clock ("Mission running ..." until the person is found, then "Found after ..."), a status line with the counts (to review, teams out, leads to verify, searched so far), **Report a sighting or clue**, **More** and **Person found**. Below it: the **Quick start** strip, the map, **Needs you now**, **Review**, **Where to search next**, then the **Mission record** and **Insights** cards with tabs. The page uses Atlassian Design System colour tokens. |
| Recall teams | After the person is found, the found banner offers **Recall N teams** for teams still out. It comments on each open assignment that the team is recalled and moves it to done. No search result is recorded, so the map does not change. |
| Ask the Coordinator | On a site with Rovo, **Ask the Coordinator: what needs doing now?** on the mission page, and **Ask the Coordinator about this detection** and **Brief this team** on the issue panel, open the Search Coordinator in Rovo chat with the question written. Where Rovo is not enabled these buttons do not show; every agent action still has its own button. |
| Search Coordinator | A Rovo agent with sixteen actions on the same backend as the buttons. |

Every action on the page and on the issue panel first checks the signed-in user's own permissions in the
project, as that user: viewing needs Browse projects, changing the mission needs Create issues, and
resetting a training mission needs Delete issues. The workflow steps (assignee, status changes, links)
are best effort: on a project where one of them is not possible, it is skipped and the mission carries on.

### The Search Coordinator agent: agent surface

One row per Rovo action in `manifest.yml`. Six actions write; ten only read. Each has a button or view
on the Sightline page. Every action is also run by the permission and wording checks in
`test/agent-eval.test.js`; the last column names the test files that check what the action returns
(files in `test/`, without `.test.js`).

| Action | What it does | Read or write | Approval | On the Sightline page | Tests |
|---|---|---|---|---|---|
| `get-situation` | Mission summary: last known point, sweep progress, detections by decision, confirmed sightings, top detections needing review, assignments, teams sent, search effort so far, and the recommended next sector with its reason. | Read | None | The page itself: **Where to search next**, **Sectors**, **Review** | `agent-eval`, `demo-replay`, `walkthrough-fixes`, `consent` |
| `get-detections` | Detections and field reports, filterable by decision, with confidence, sector, location, and distance and direction from the last known point. Can put first the pending photos whose Not a person call would lower their sector's chance the most. | Read | None | **Review** card and **Detections and reports** table | `impact` |
| `get-probability-map` | Every sector's POA and cumulative POD, most likely first, with any open assignment and the probability outside the map. | Read | None | **Search map** and **Sectors** table | `agent-eval` |
| `propose-assignment` | The best next sector for a team of a given POD (default 60%), with the reason in numbers and two alternatives. | Read | None | **Where to search next** | `agent-eval`, `mission` |
| `plan-teams` | Where to send 1 to 6 teams at once: each sector's POA, POD so far, that team's chance of a find and the plan's running total. Creates nothing. | Read | None. The prompt tells the agent to offer the assignments and create them only if the user agrees. | **Plan N teams** (2 to 4) | `agent-eval`, `mission`, `plan`, `demo-replay` |
| `create-assignment` | Creates the assignment issue for one sector, assigned to the user or to a person named from `get-available-searchers`. | Write (`CREATE`) | Rovo approval card | **Assign a team** (sector panel), **Assign a team to** (top sector), **Assign all N** | `agent-eval`, `mission`, `accountability` |
| `mark-person-found` | Records that the person was found, from a detection, a report or a sector. Ends the search and comments on the detection's issue. | Write (`UPDATE`) | Rovo approval card. The prompt tells the agent to ask where first if the user did not say. | **Person found**, then **Mark person found** | `agent-eval`, `mission`, `accountability` |
| `record-decision` | Records confirmed, dismissed or unsure on a detection or report, by id or issue key. | Write (`UPDATE`) | Rovo approval card | **Person** / **Not a person** / **Unsure** in **Review** (**Credible lead** / **Not credible** / **Unsure** for reports) | `mission`, `accountability`, `consent` |
| `record-search-result` | Records a returned team's POD estimate (30, 50, 70 or 90%), its track spacing and sweep width, or both, for a sector or assignment issue. With the effort it returns the coverage POD line; with both the map uses the lower. Closes the assignment and reports how the sector's probability moved. | Write (`UPDATE`) | Rovo approval card. Any other POD is refused, and the prompt tells the agent to ask which of the four is closest. A spacing without a sweep width is refused. | **30%** / **50%** / **70%** / **90%** and **From spacing…** in the sector panel or in **Needs you now** | `agent-eval`, `mission`, `demo-replay`, `coverage` |
| `brief-team` | A radio-ready briefing for one sector: location and distance from the last known point, area, POA, POD so far, detections and reports to check first, and how to report back. Uses the assignment issue the user is viewing when no sector is given. | Read | None | **Team briefing** in the sector panel | `agent-eval`, `mission` |
| `get-next-steps` | The search manager's to-do list, most urgent first: teams back and waiting for a POD, teams out longer than expected (3 hours by default), leads with no team, strong detections not reviewed, and the next sector. Each item names the action that does it. | Read | None. The prompt tells the agent to offer the first item; each write still needs approval. | **Needs you now** and its **Full to-do list** | `agent-eval`, `walkthrough-fixes` |
| `what-if` | Tests a plan without recording it: if a sector is searched at a POD and nobody is found, how each sector's chance moves and whether the top pick changes. Runs the map's own update on a copy. | Read | None | **What if searched?** in the sector panel | `agent-eval`, `mission` |
| `get-handover` | Shift handover: what happened since a time (default 12 hours), how each sector's probability and POD moved because of it (the map is rebuilt without the later records to measure the change exactly), teams still out and what waits for review. | Read | None | **More**, then **Handover** | `agent-eval`, `mission` |
| `get-available-searchers` | People the search manager could send, with how many open Sightline assignments each has, from the user's Atlassian teams in the Teamwork Graph or, when the graph gives nothing, Jira's assignable users. Says which. Never says anyone is free or on shift. | Read | None | **Who can go** in **Where to search next** | `twg` |
| `report-sighting` | Files a field report (sighting or clue) at a latitude and longitude. | Write (`CREATE`) | Rovo approval card | **Report a sighting or clue**, then **File report** | `agent-eval`, `accountability` |
| `write-after-action-report` | Writes the after-action report issue. | Write (`CREATE`) | Rovo approval card | **Write after-action report** (in **More**, or on the found banner) | `agent-eval` |

Asking the agent for the situation or for next steps also ticks the Rovo step of the page's Quick start.

After each answer the agent suggests up to three short follow-up questions (the `followUpPrompt` in
the manifest). The prompt tells it to use only sectors, issue keys and numbers already in the answer.

The same sixteen actions are also declared as tools of a `rovo:mcp` server, "Sightline search tools",
so an outside MCP client can call them. This module is in Preview, and a site admin must turn it on
before an outside client can connect. The tools name the same action modules, so they run the same
code and permission checks. Not yet checked live with an outside client.

The actions that change something are declared with the `CREATE` or `UPDATE` verb, so in Rovo chat
each write shows Rovo's approval card and runs only after the person confirms it. Through the
`rovo:mcp` server, the outside MCP client decides how to confirm a write, not Rovo's card; the app
still checks the user's Jira permissions. Every action checks first, as the signed-in user, that they can browse the
project (and create issues, for the actions that change something), because the agent's inputs come
from a language model. The agent's prompt tells it to use the actions and never invent numbers, to give
its reasons, to propose and wait for approval, and never to say that nobody is in an area. What the agent did is
marked on the issue: "through the Rovo agent" on a decision, and "approved the Rovo agent's proposal"
on an assignment. The decision log marks it "(through the Rovo agent)".

## How it works

```
Jira project page (Custom UI, React, ui/) --+
Jira issue panel "Sightline" (UI Kit) ------+--> resolver --+
Rovo agent actions (src/rovo.js) ---------------------------+
Jira issue-updated trigger (src/index.js) ------------------+--> mission.js --> Jira REST (issues, comments,
                                                            |        |          attachments, properties,
                                                            |        |          transitions, assignee, links)
                                                            |        +--------> Forge KVS (mission, decisions,
                                                            |                   assignments)
                                                            +--> searchmap.js / scenario.js (pure functions)
```

- Everything runs inside Forge. The app makes no network requests outside Atlassian: the manifest
  declares no external addresses and no remote backend. Plain-words field reports are read through
  Forge LLMs (the `llm` module), which the Forge platform provides.
- The project page is a Custom UI React app in `ui/`, built with Vite to `ui/dist`, which is committed.
  The training mission's basemap is two pre-rendered images bundled with the page, so no map tiles are
  fetched. The issue panel is UI Kit.
- The training mission's detections, frame footprints and photo crops are bundled with the app
  (`src/data/training-mission.js`), so the replay works on any site.
- State lives in Forge storage, keyed by project: one mission record, one record per detection or
  report, one per sector assignment. Records are read by key, so a decision shows on the map the moment
  it is made. The probability map is not stored; it is recomputed from these records on every read.
- Jira is the record. Detections, reports, assignments and the after-action report are standard Jira
  tasks with labels and issue properties: no custom fields, issue types or project setup.

**Forge modules:** `jira:projectPage` (Custom UI, React) for the mission page; `jira:issuePanel` (UI Kit) for the detection and assignment panel; `rovo:agent` (the Search Coordinator) with sixteen `action` modules; a reusable `rovo:skill` (skills/search-theory) that teaches any agent the search-theory rules; an `automation:actionProvider` offering two of the actions to Jira Automation; two `trigger` modules, on `avi:jira:updated:issue` (an assignment moved to done on the board) and `avi:jira:commented:issue` (field reports typed as comments, including from the Jira mobile app); and a `scheduledTrigger` that runs hourly, releases training sweep waves that fell due, and reminds teams out over 3 hours with no search result; an `llm` module (`field-report-reader`, Claude) that reads plain-words field reports; and a `rovo:mcp` module ("Sightline search tools") that offers the sixteen actions as MCP tools.

**Scopes:** `read:jira-work`, `write:jira-work`, `read:jira-user` (display names in the decision log, and assignable users for Who can go), `storage:app`, and `read:graph:user:atlassian` and `read:graph:team:atlassian` (read-only: the user's Atlassian teams and their members from the Teamwork Graph, for Who can go).

### The search model

The map is a grid of cells, each holding the probability that the person is in it (probability of area,
POA), plus the probability they are outside the map. A real mission's starting map falls off
exponentially with distance from the last known point, holding 90% inside the map.

When a search finds nobody, Bayes' rule moves probability away from what was searched:

```
p_i ← p_i (1 − pod_i) / (1 − Σ_j p_j pod_j)
```

Three things count as a search that found nobody: photo coverage flown by the drone, a drone detection
reviewed as Not a person (POD 0.9 for its cells), and a team assignment at its reported POD. Independent
looks at a cell combine as 1 minus the product of their misses.

In the training mission, the simulated drone sweep credits each photographed cell with POD = 0.864 ×
the share of the cell the photo covers, where 0.864 is the detector's recall on the public HERIDAL test
split (`scripts/build_training_mission.py`). That figure is optimistic: the split has been reported to
leak, and the figure does not allow for a person hidden under tree canopy. So the training map gives
the sweep more credit than a real sweep would earn.

Two rules keep the credit honest:

- Review credit is counted once per photo and cell. Two dismissed detections from the same photo that
  share a cell credit it once; detections from different photos are separate looks.
- A cell's cumulative POD is capped at 95%, however many times it is searched.

When a sector is searched again, its earlier searches stay on the map and in the decision log. Updates
commute, so the order decisions arrive in does not change the map. A cell never reaches zero, which is
why Sightline reports cumulative POD per sector instead of saying nobody is there.

## Testing

`npm test` runs 225 tests with Node's built-in test runner. The mission tests run against in-memory
stand-ins for Forge storage and the Jira REST API (`test/helpers/fake-forge.js`), so no Jira site is
needed.

- **Search map (13):** POD from effort follows 1 - exp(-W/S) and is never recorded higher than that; the map always sums to 1; a known case matches Bayes' rule by hand; searches commute;
  POD 0 changes nothing; a cell never reaches zero below POD 1; inputs are never changed; bad input is
  rejected; sector POA and cumulative POD; ranking skips open assignments; the bundled training mission
  is consistent.
- **Real-mission maps (6):** the prior holds 90% and peaks at the last known point; the grid is centred
  and the right size; a wider travel distance spreads the prior; bad input is rejected with a readable
  message; sector centres and bearings.
- **Plans and search credit (11):** a plan sends each team to a different sector; the first pick is the
  current top recommendation; the running chance equals the exact chance of a find and never falls;
  `exclude` and `first` are respected; planning never changes its inputs; repeated looks combine as a
  product of misses up to the POD cap; one photo credits a shared cell once.
- **Mission, resolvers, agent and export (32):** an assignment is assigned to its creator, moved to in progress
  and linked to the sector's pending detections; decisions move the detection's issue; a site where
  transitions, assignees and links all fail still runs the mission; marking the person found, from a
  detection or from a sector, ends the search and shows in the page data, the agent's answers and the
  after-action report; an open search is reported as still open; searching a sector again keeps the
  earlier search and stays under the cap; two pages releasing the same sweep wave create its issues
  once; moving an assignment to done in Jira marks the team back and asks for the POD without changing
  the map; UI resolvers check the user's project permissions; a passed
  check is reused for a short while; Forge's consent prompt is let through; the `plan-teams`,
  `mark-person-found`, `record-search-result` and `brief-team` agent actions; concurrent assignment of one
  sector; the training score hides labels until a decision and counts only the first call; ICS 204
  briefings on assignments; importing detections from CSV or JSON; absolute links in the after-action
  report; and the GeoJSON export.
- **Scored by team-hours (4):** the same comparison measured against hours of effort, with walking time from the last known point to each sector at 3 km/h and 0.2 km² searched per team-hour. Re-ranking still beats the fixed plans (tight scenario after 16 hours: 73% against 52% for the plan ranked once and 29% for the sweep). A rule that ranks by chance per hour picks the same sectors here, because the nearest sectors already hold the most probability, so the app does not add it (`test/effort.test.js`).
- **Pre-flight check (5) and overdue reminders (4):** `test/preflight.test.js`, `test/nudge.test.js`.
- **Moving subject (4):** the strategy comparison rerun with the person drifting 10% per team into neighbouring sectors, which the map does not model. Sightline was never behind the grid sweep, and at most 0.2 percentage points behind the plan ranked once; the guarantee that it never falls behind that plan only holds when the person stays put.
- **Distance rings (9) and review impact (3):** `test/rings.test.js`, `test/impact.test.js`.
- **Added in the last build round (34):** sweep waves timed from the server clock and released once each, even
  with two readers at once, by a page read from someone who may create issues or by the hourly trigger, never by Rovo's reads or the issue panel (`test/waves.test.js`); comments posted as the person who acted, falling back
  to the app without consent (`test/comments.test.js`); a plain consent message from the agent
  (`test/consent.test.js`); the strategy card's numbers (`test/strategy-card.test.js`); and the agent
  check table in [docs/AGENT_EVAL.md](docs/AGENT_EVAL.md), one test per row (`test/agent-eval.test.js`).
- **Plain-words field reports, coverage cross-check and page counts (25):** the model reading is checked against the comment, so a number the comment does not contain is dropped; a reading writes nothing until "confirm"; confirm from someone without permission records nothing; an issue from an earlier mission is never sent to the model; a model error, quota or timeout leaves the comment alone; at most one model call per issue per minute; a comment never marks the person found; commands never call the model (`test/llm-fieldreport.test.js`, `test/llm-model-pick.test.js`). Coverage POD 1 - e^(-W/S), the lower of the two when both are given, the POD cap, and the cross-check line in the map, log and report (`test/coverage.test.js`). The status line counts and **Needs you now** order (`test/ui-status.test.js`).
- **Does the recommendation help? (3):** an exact comparison of three ways to send teams at POD 0.6, one
  sector per team. *Sightline* re-ranks on the updated map before every team, as the app recommends;
  *static* ranks sectors once by starting probability; *sweep* goes A1, A2, … D4. The chance the person
  has been found is computed exactly from the map, not sampled:

  | Scenario | Found after 8 teams: Sightline / static / sweep | Teams to reach 50%: Sightline / static / sweep |
  |---|---|---|
  | 1 km radius, 400 m travel distance | 40.3% / 38.8% / 27.0% | 12 / 13 / 14 |
  | 1 km radius, 150 m travel distance | 67.2% / 50.7% / 27.0% | 5 / 7 / 11 |
  | 2 km radius, 1500 m travel distance | 33.4% / 33.4% / 27.0% | 15 / 15 / 15 |

  In these scenarios, re-ranking never fell behind either fixed plan; search theory predicts it should do
  at least as well on average.
  It helps most when the subject probably stayed close, and hardly at all when the starting map is nearly
  flat. In every case 10% of the probability is outside the map, which no plan can find.

Everything else was tested by hand on a Jira Cloud site: the training mission from start to reset, decisions
from the page, the panel and Rovo, assignments and POD, field reports, a real mission in a team-managed
business project, the after-action report, and End mission.

Checked live on Dec 18, 2026, in a team-managed business project that had never run Sightline: the
redesigned mission page (status line, **Needs you now**, **Mission record** and **Insights** tabs,
**Quick start** strip), the mission clock, reviewing photos, assigning teams, the coverage POD from
track spacing and sweep width on the page, the "Nobody found in ..." note, plain-words field reports
and "confirm", **Ask the Coordinator**, the agent's follow-up suggestions, and the agent assigning a
team, briefing it and recording its result, each write behind Rovo's approval card.

Not yet checked live: the `POD 70 spacing 20 sweep 25` comment command, the keyboard map, and the
`rovo:mcp` tools with an outside MCP client. The unit tests above cover their backend logic.

## Limits

- The training data is real aerial test photos (HERIDAL) placed on a **simulated flight path** on a map
  of Mount Seymour, British Columbia. The photos were taken elsewhere, for research. No real person is
  missing.
- Sightline has not been used on a real search or in a field trial.
- Person detection on new photos is not part of this app. The detector that produced the training
  detections runs outside it, in the original [Sightline](https://github.com/Drivera0/sightline) project.
  A real mission in this app works from field reports, team searches and detections imported from any
  detector's output (CSV or JSON).
- A dismissed photo detection credits the cells around it at a review POD of 0.9: a person looked closely
  at that crop and saw nobody. That is an assumption about a careful reviewer on a sharp photo; under
  trees or in poor light a real review is worth less, and the setting should be lower.
- The app makes no outside network requests. The manifest declares no external addresses.
- Plain-words field reports depend on Forge LLMs being available on the site. A language model can
  misread a comment, which is why nothing is recorded until a person replies "confirm". When the model
  is not available, out of quota or slow, the comment is left alone and the commands still work.
- The map is only as good as its inputs. POD values are estimates entered by people, chosen from 30%,
  50%, 70% or 90%, or worked out from track spacing and a sweep width the team estimates. The starting map is a simple distance falloff, not a lost-person-behaviour model by
  subject category. Recommendations and plans assume a team POD of 60%.
- One mission per project at a time. Once the person is marked found, the search cannot be reopened;
  start a new mission to search again.
- Ending a real mission keeps its issues but removes the map, so write the after-action report first.
- The Jira workflow steps depend on the project: if its workflow has no transition to an in-progress or
  done status from where the issue is, or the assignee or link cannot be set, that step is skipped.

## Built during Codegeist 2026

Everything in this repository was written during the submission period, starting Dec 18, 2026. It builds on
the separate [Sightline](https://github.com/Drivera0/sightline) project (tag `codegeist-start`) for the
training data and the basemap images only: no code was copied. See [PROVENANCE.md](PROVENANCE.md) for
exactly what was reused and under which licence. Privacy policy: [docs/PRIVACY.md](docs/PRIVACY.md).

## Development

```sh
npm install                               # backend, issue panel and test dependencies
npm test

cd ui && npm install && npm run build     # builds the project page to ui/dist
cd ..

forge lint
forge deploy
forge install
```

Build the UI before `forge deploy` whenever anything in `ui/src` changed: the manifest serves the project
page from `ui/dist`, and that folder is committed so a deploy from a fresh clone works without a build.
