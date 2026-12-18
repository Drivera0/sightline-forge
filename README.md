# Sightline for Jira: search mission control

Sightline turns a search for a missing person into Jira work. Drone detections and field reports become
issues, every decision is logged on the issue it changed, and a probability map shows where the person
most likely is and how thoroughly each sector has been searched. A Rovo agent, the Search Coordinator,
reads the live mission and proposes the next assignment; a person approves it before anything is written.

Sightline never declares an area empty. It reports how well each area was searched (probability of
detection, POD), because a sector searched once at 60% still holds the person 40% of the time.

Built on Atlassian Forge for Codegeist 2026. Category: Apps for Specialized Industries. Bonus: Best Agents.

## Judge quick start (about 5 minutes)

**Needs:** a Jira site where you are an admin, and any project. Rovo is needed only for step 4; every
agent action also has a button on the page.

1. **Install** with the installation link in the Devpost entry and pick your site.
2. **Open the page.** In any project, open the project tab bar's **More** menu and choose
   **Sightline mission**. Click **Start training mission**.
   - Expect: 36 drone detections arrive as Jira issues in six waves, each with its photo crop attached
     and labelled `sightline-training`. Real aerial test photos on a simulated flight path; no real
     person is missing.
3. **Make decisions and watch the map move.**
   - In **Review queue**, answer **Person**, **Not a person** or **Unsure** for the top detection. A
     comment with who decided and when appears on that issue, and the map and sector table update.
   - Click **Assign a team to** the top sector. An assignment issue is created. Open it, open
     **View app actions → Sightline detection**, and click **Searched at 70% POD**. That sector's
     probability drops, the others rise, and the recommendation changes.
   - Click **Report a sighting or clue**, enter a point on the map and a note. It becomes an issue at the
     top of the queue; mark it **Credible lead** and its sector goes to the top of the list.
4. **Ask the agent.** Open Rovo chat, choose **Change agent**, search for **Search Coordinator**, and try:
   - "What's the situation?"
   - "Where should we send the next team?" (it gives POA, POD and POS with distance and direction)
   - "Yes, create the assignment." Rovo shows an approval card; nothing is written until you confirm.
   - "Write the after-action report"
5. **Write the record.** Click **Write after-action report**: a Jira issue with a sector table, confirmed
   leads, the full decision log and the method's limits.
6. **Clean up.** **Reset mission** deletes every issue the training mission created and deletes its stored
   state. Assignments, reports and the after-action report made during a training mission carry the same label and are removed too.

**A real mission instead of the replay:** on the start screen choose **Start a real mission instead**, enter
a last known point, a search radius and a typical travel distance. Sightline builds a 40 × 40 cell map in
16 sectors around that point. Real missions are labelled `sightline-mission`; **End mission** keeps all of
their issues as the record.

**If something looks stuck:** reload the page. The panel on an issue from an ended mission says so instead
of showing stale numbers.

## Why this exists

When someone is lost in the backcountry, a volunteer search team's manager has to decide where to send
the next team with whatever they know: drone photos someone has to look at, field reports arriving by radio,
and which sectors have already been walked and how carefully. Teams usually track this on whiteboards,
paper ICS forms and spreadsheets. The probability math that says where to look next has been standard in
search theory since Koopman's work in the 1940s, but it rarely makes it onto the whiteboard.

Most volunteer search groups are nonprofits. Atlassian gives eligible nonprofits Jira and Rovo for free, so
mission control can live in the tool the team may already use for its other work. North Shore Rescue in
British Columbia is the motivating example; it is not a partner and has not used this app.

## What it does

| Piece | What happens in Jira |
|---|---|
| Detections | Each drone detection is a Jira task with the photo crop attached, its position, confidence and sector in an issue property, and the labels `sightline` and `sightline-detection`. |
| Review | Person / Not a person / Unsure from the page queue, the issue panel or the agent. Each decision adds a comment saying who decided, how (page, panel or Rovo agent), and the effect on the map. |
| Field reports | Sightings and clues from teams become issues. A credible lead puts its sector first; a dismissed report gives no search credit, because nobody searched there. |
| Assignments | "Search sector B2" is an ordinary Jira task with the sector's centre, area and the reason it was chosen. Recording the team's POD on it updates the map. Sectors can be searched again. |
| Probability map | An SVG heat map of the 40 × 40 grid with sector labels, detections (dots) and reports (diamonds), plus a table of POA and cumulative POD per sector. |
| Recommendations | Sectors ranked by probability of success (POS = POA × team POD), with distance and direction from the last known point. Confirmed people and credible leads come first. |
| After-action report | A Jira issue holding the mission summary, sector table, confirmed leads, the last 60 decisions with who and when, and the method and its limits. |
| Search Coordinator | A Rovo agent with eight actions on the same backend as the buttons. |

### The Search Coordinator agent

| Action | Kind | What it does |
|---|---|---|
| `get-situation` | read | Mission summary: sweep progress, review backlog, confirmed leads, open assignments, the top recommendation. |
| `get-detections` | read | Detections and reports, filterable by decision, with confidence, sector and distance and direction from the LKP. |
| `get-probability-map` | read | Every sector's POA and cumulative POD, and the probability outside the map. |
| `propose-assignment` | read | The best next sector for a team of a given POD, with the numbers and the runners-up. |
| `create-assignment` | write | Creates the assignment issue. Rovo asks a person to approve first. |
| `record-decision` | write | Records Person / Not a person / Unsure on a detection or report. |
| `report-sighting` | write | Files a field report at a point on the map. |
| `write-after-action-report` | write | Writes the after-action report issue. |

Every action checks first, as the signed-in user, that they can browse the project (and create issues, for
writes), because the agent's inputs come from a language model. The agent's prompt tells it to use the
actions and never invent numbers, to give its reasons, to propose and wait for approval, and never to call
an area empty. Write actions are marked on the issue as done "through the Rovo agent".

## How it works

```
Jira project page (UI Kit) ─┐
Jira issue panel (UI Kit) ──┼─► resolver ─┐
Rovo agent actions ─────────┘             ├─► mission.js ─► Jira REST (issues, comments, attachments, properties)
                                          │        │
                                          │        └──────► Forge KVS (mission state, decisions, assignments)
                                          └─► searchmap.js / scenario.js (pure functions, unit tested)
```

- Everything runs inside Forge. The app makes no calls outside Atlassian, so Forge marks it eligible for
  **Runs on Atlassian**. There is no backend to go down while you test.
- The training mission's detections, frame footprints and photo crops are bundled with the app
  (`src/data/training-mission.js`), so the replay works on any site.
- State lives in Forge storage, keyed by project. Records are read by key rather than by storage query, so
  a decision shows on the map the moment it is made.
- Jira is the record. Detections, reports, assignments and the after-action report are standard Jira tasks
  with labels and issue properties: no custom fields, issue types or project setup.

**Forge modules:** `jira:projectPage`, `jira:issuePanel`, `rovo:agent`, eight `action` modules, `function`.
**Scopes:** `read:jira-work`, `write:jira-work`, `storage:app`.

### The search model

The map is a grid of cells, each holding the probability that the person is in it (probability of area,
POA), plus the probability they are outside the map. A real mission's starting map falls off
exponentially with distance from the last known point, holding 90% inside the map.

When a search finds nobody, Bayes' rule moves probability away from what was searched:

```
p_i ← p_i (1 − pod_i) / (1 − Σ_j p_j pod_j)
```

Three things count as a search that found nobody: photo coverage flown by the drone, a detection reviewed
as Not a person (POD 0.9 for its cells), and a team assignment at its reported POD. Updates commute, so the
order decisions arrive in does not change the map. A cell never reaches zero, which is why Sightline reports
cumulative POD per sector instead of calling it empty.

## Testing

`npm test` runs 21 tests with Node's built-in test runner and no other dependencies:

- **Search map (12):** the map always sums to 1; a known case matches Bayes' rule by hand; searches commute;
  POD 0 changes nothing; a cell never reaches zero below POD 1; inputs are never changed; sector POA and
  cumulative POD; ranking skips open assignments; the bundled training mission is consistent.
- **Real-mission maps (6):** the prior holds 90% and peaks at the last known point; the grid is centred
  and the right size; bad input is rejected with a readable message; sector centres and bearings.
- **Does the recommendation help? (3):** an exact comparison of three ways to send teams at POD 0.6, one
  sector per team. *Sightline* re-ranks on the updated map before every team, as the app recommends;
  *static* ranks sectors once by starting probability; *sweep* goes A1, A2, … D4. The chance the person
  has been found is computed exactly from the map, not sampled:

  | Scenario | Found after 8 teams: Sightline / static / sweep | Teams to reach 50%: Sightline / static / sweep |
  |---|---|---|
  | 1 km radius, 400 m travel distance | 40.3% / 38.8% / 27.0% | 12 / 13 / 14 |
  | 1 km radius, 150 m travel distance | 67.2% / 50.7% / 27.0% | 5 / 7 / 11 |
  | 2 km radius, 1500 m travel distance | 33.4% / 33.4% / 27.0% | 15 / 15 / 15 |

  Re-ranking never falls behind either fixed plan, which search theory predicts for equal-cost searches.
  It helps most when the subject probably stayed close, and hardly at all when the starting map is nearly
  flat. In every case 10% of the probability is outside the map, which no plan can find.

Everything else was tested by hand on a Jira Cloud site: the training mission from start to reset, decisions
from the page, the panel and Rovo, assignments and POD, field reports, a real mission in a team-managed
business project, the after-action report, and End mission.

## Limits

- The training mission replays real aerial photos (HERIDAL) on a **simulated flight path**. Sightline has
  not been used on a real search or in a field trial.
- The detector that produced the training detections runs outside this app, in the original
  [Sightline](https://github.com/Drivera0/sightline) project. This app does not run detection on new photos;
  that would need either an external backend or a detector small enough to run inside Forge.
- The map is only as good as its inputs. POD values are estimates entered by people, and the starting map
  is a simple distance falloff, not a lost-person-behaviour model by subject category.
- One mission per project at a time.
- Ending a real mission keeps its issues but removes the map, so write the after-action report first.

## Built during Codegeist 2026

Everything in this repository was written during the submission period, starting Dec 18, 2026. It builds on
the separate [Sightline](https://github.com/Drivera0/sightline) project (tag `codegeist-start`) for the
training data only: no code was copied. See [PROVENANCE.md](PROVENANCE.md) for exactly what was reused and
under which licence. Privacy policy: [docs/PRIVACY.md](docs/PRIVACY.md).

## Development

```sh
npm install
npm test
forge lint
forge deploy
forge install
```
