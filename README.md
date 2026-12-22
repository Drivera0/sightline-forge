# Sightline for Jira: search mission control

Sightline turns a search for a missing person into Jira work. A person detector's results (bundled for
the training mission; on a real mission imported from any detector, or found by **Analyse a photo**, which
runs the team's detector in the browser) and field reports become issues, every decision is logged on the issue it changed, and a probability map shows where the person
most likely is and how thoroughly each sector has been searched. A Rovo agent, the Search Coordinator,
reads the live mission and proposes where to send teams; in Rovo chat a person approves each write first.

Sightline never says nobody is in an area. It reports how well each area was searched (probability of
detection, POD), because a search at 60% POD misses a person who is there 40% of the time. A sector that
had a 20% chance before such a search still has about a 9% chance after it (0.2 × 0.4 ÷ (1 − 0.6 × 0.2)).

Built on Atlassian Forge for Codegeist 2026. Category: Apps for Specialized Industries. Bonuses: Best Agents, Best app with Atlassian MCP, Best apps with Teamwork Graph integration (**Who can go** reads the user's teams from the graph).

## Why this matters

SARVAC's Wright and Smith wrote that cumulative POD and shifting POA for ten segments "can take hours" by hand
([2020](https://journalofsar.com/wp-content/uploads/2020/04/v4-9bTHE-SAR-PLANNING-P-181101-Smith-and-Wright.pdf.pdf)).
The Washington State SAR Planning Unit finds teams' POD estimates often inaccurate
([Mansfield et al., 2020](https://journalofsar.com/wp-content/uploads/2020/04/pragmatic-approach-sar.pdf)). Given
track spacing and sweep width, Sightline checks a team's POD and uses the lower.

Time matters: in 3,287 Oregon search subjects (1997–2003), search time was the only factor that predicted survival ([Adams et al., 2007](https://pubmed.ncbi.nlm.nih.gov/17590071/)), and among 1,703 US searches for people aged 65 or over, longer searches were linked to death ([2022](https://pubmed.ncbi.nlm.nih.gov/36226336/)). Sightline does not claim to shorten a search; it keeps the planning math and the record from being the slow part.

Drone photos add a new bottleneck: one wide-area flight can produce 1,000 to 50,000 images, and in one search 18,759 frames were cut to 1,377 for people to check by hand ([arXiv 2309.01904](https://arxiv.org/abs/2309.01904)). Sightline turns each detection into a Jira issue a person decides.

The need is not rare. In 2025, 2,778 adults reported missing in Canada were recorded as having wandered off or got lost ([RCMP NCMPUR](https://canadasmissing.ca/pubs/2025/index-eng.htm)), and the US National Park Service alone responds to about 4,500 search and rescue incidents a year ([NPS](https://www.nps.gov/orgs/aviationprogram/visitor-protection.htm)).

Two NSW coroner's findings describe searches that stopped short. In the Lloyd inquest (Sept 2025), the person
was found 1.84 km from where their car was left after the search was suspended, inside the 4.7 km lost-person-behaviour boundary
it had not covered ([findings](https://coroners.nsw.gov.au/documents/findings/2025/Inquest_into_the_death_of_Rohan_Lloyd.pdf)).
In the Kuo inquest (Sept 2026), the person was found inside the search radius for their profile; lacking contemporaneous
records, the court could not tell how search areas were defined ([findings](https://coroners.nsw.gov.au/documents/findings/2026/Inquest_into_the_death_of_Hsiu_Kuo.pdf)).
The court found both died before the land search began; nothing suggests a tool would have changed that.
Sightline keeps that record: what was searched, how thoroughly and why.

## Who it is for, first

Volunteers do most ground search in Canada: SARVAC has 9,000 members in 300 teams ([Public Safety Canada](https://www.publicsafety.gc.ca/cnt/mrgnc-mngmnt/rspndng-mrgnc-vnts/nss/srv-brs-en.aspx)), and in British Columbia 3,200 volunteers in 78 teams respond to 1,960 incidents a year ([BCSARA, May 2025](https://bcsara.com/2025/05/familiar-territory-false-security-95-of-bc-search-and-rescues-involve-locals/)). Each assignment issue is written in the fields of an ICS 204, a form in both FEMA's ICS set and BC's SAR form set ([BC SAR ICS forms, 2015](https://myem.jibc.ca/wp-content/uploads/2014/04/ICS-FORMS-INSTRUCTIONS-Compiled-20150929.pdf)).

The first realistic user is search-management training: courses, exercises and after-action reviews. The
training mission scores each photo call against the dataset's labels, logs every decision with a name and a time,
and ends in an after-action report. A trainer needs one Jira site and no change to how a team runs live searches.

Next come the planning sections of volunteer search teams, for searches that run past the first shift.
Atlassian gives eligible nonprofits Jira, with Rovo, at no cost for up to 25 users
([Atlassian, Feb 2026](https://www.atlassian.com/blog/announcements/new-nonprofit-discounts)). The closest known
crisis use of Jira is Salvation Army Australia, which coordinated field contacts in Jira Service Desk during the
2019–20 bushfires ([Twilio](https://twilio.com/blog/twilio-atlassian-the-salvation-army-support-australians-during-crises)).

No SAR team is known to run searches in Jira today, and no search practitioner has reviewed Sightline yet.

## Judge quick start (about 5 minutes)

Rovo is needed only for the chat part of step 4. Every step, step 4 included, also works from a button on
the page, so a site without Rovo can follow them all.

You need a Jira site where you can install apps, and any project where you can create and delete
issues. The first load of the Sightline page can take up to about 30 seconds while Forge starts the app;
later loads are quicker.

The MCP server is not part of these steps. For it, see step 8 of [JUDGES.md](JUDGES.md): a site admin turns its 13 read-only tools on first.

The steps can be done in any order, and you can review, assign and record results however you like.
Each step says what to expect in general. The exact names and numbers you will see on a fresh training
mission, if you follow the steps in order, are given after "On a fresh training mission". Those are
checked by `test/demo-replay.test.js`, which runs the steps against an in-memory Jira (timings are
approximate; a number that can vary is written "e.g."). Wording in quotation marks is what the page shows.

The training mission replays bundled detector results: real aerial test photos (HERIDAL) with the boxes
a person detector from an earlier project found, on a simulated flight path. On a real mission you
import your own detector's results, or use **Analyse a photo**: it runs that same team's detector in
your browser on a photo you choose (the photo is not uploaded). The training map's starting probability is a
scenario assumption made by the scenario author: it falls off with distance from the last known point
and is raised near a trail corridor and a creek drainage drawn on the map, not taken from lost-person
statistics.

1. **Install and start.** Install with the installation link in the Devpost entry and pick your site.
   Open any project and choose **Sightline mission** in the project's tab bar (or under **More**; in a
   project made after installing, click **+** > **Apps** > **Sightline mission** > **Add to navigation**). If
   Jira asks you to allow access, allow it; do this once before using the Rovo agent too. Click **Start
   the training mission**.
   - Expect: a "Drone sweep in progress" bar, then 36 detections arriving as Jira issues in 6 waves
     within about a minute, each labelled `sightline-training`, on a map of 16 sectors. No real person
     is missing. The sweep runs on the server's clock: if you go straight to the Rovo agent after
     **Start**, every read already counts the waves flown by then (map and detection lists); detections
     whose Jira issue is not made yet say "issue being created" until the page is next opened by
     someone who can create issues, or the hourly job runs. Read actions write nothing.
   - The first screen is the **Mission Brief**: the map large, one sentence built from the mission data
     ("Brighter means more likely. Drones flagged ... photos." on the dark theme; "Darker" on the light
     one), the job ("Your first job: check them.") and one button, **Start reviewing (N)**. The other
     panels unlock as the steps happen, each with a short "New" outline: **Review** after **Start
     reviewing**; **Where to search next**, the teams and a sector summary after the first review;
     **Needs you now** and the timeline after the first assignment; **Insights** after the first plan.
     The sentence and button follow the step ("Assign a team to B3", "Record B3's result", ...).
   - Prefer everything at once? Click **Full console** in the header (kept per browser; **Guided view**
     brings the brief back). Hiding or finishing the quick start also shows every panel. The steps
     below name panels that the brief may not have unlocked yet; **Full console** shows them all.
2. **Review photos.** Click **Start reviewing**, then decide **Person**, **Not a person** or
   **Unsure** on the **Review** card (or press **P**, **N**, **U**). The card says what a call does to
   the map before you make it. The answered card leaves with its answer stamped on it, the photo's
   sector flashes on the map (blue as its chance drains, orange for a lead) and **Review** counts down.
   - Expect: a "Training check" line saying whether your call matches the dataset label, the **Review**
     chip's score, and a comment on the issue with your name. (Twelve photos have no person label in the
     dataset but show, or may show, a person; those are not scored, and the line says so.) A confirmed person puts its sector first
     in **Where to search next**, because a confirmed sighting goes first until a team searches there.
     Click **Assign a team to** that sector to send a team to check the lead.
   - On a fresh training mission: the top item is D-22, at 82% detector confidence. **Person** gives
     "Training check: D-22 is a labelled person in the dataset. Your call matches.", the chip reads
     "Score 1/1", and D-22's sector, C3, goes first.
3. **A search that finds nobody.** Assign a team to the sector **Where to search next** names. Click that
   sector on the **Search map**; under "Team back? How thoroughly did they search:" click a POD, for
   example **70%**.
   - Expect: that sector's chance drops, every other sector's chance rises, the top pick usually changes, and the
     assignment moves to done with a comment saying the map moved probability to other sectors. For a
     few seconds **Where to search next** shows "Nobody found in ... at 70%: ...".
   - On a fresh training mission, after step 2: the sector is B3; its chance drops from 10% to 3.2% and
     the recommendation moves to C2.
   - Optional, before clicking 70%: click **From spacing…**, enter spacing 20 and sweep width 25. The
     panel shows "Coverage 1.25 → POD 71%". Then click **70%**: the map uses the lower figure, 70%.
4. **Ask the agent (Rovo).** Click **Ask the Coordinator: what needs doing now?** (or open Rovo chat,
   choose **Search Coordinator** and ask "What needs doing now?").
   - Expect: a short to-do list (teams back waiting for a POD, strong detections not reviewed yet, the
     next sector to search with its POA, POD so far and a team's chance of a find).
   - Then type "Assign a team to" and the sector it names, and confirm Rovo's approval card.
   - Expect: nothing is written before you confirm. Then a "Search sector ..." issue, assigned to you
     and in progress; the mission page shows the team within about 10 seconds.
   - On a fresh training mission, after steps 2 and 3: the list starts with D-07 and the next sector is C2.
   - Without Rovo: click **Full to-do list** in **Needs you now** for the same to-do list, then **Assign a
     team to** on the page. Same result.
5. **Person found and the report.** Click **Mark person found**, choose a confirmed detection (or a sector),
   click **Mark person found**. Then click **Write after-action report** on the banner and open the issue
   it links to.
   - Expect: a banner "Person found in sector ..." with the time from mission start. The clock next to
     the mission name stops at "Found after ...". No more teams can be assigned. The banner offers
     **Recall N teams** for the teams still out.
   - The report has eight sections: Outcome, Summary, Sectors, Confirmed sightings and credible leads,
     Training score: the review against the dataset labels, Decision log, Agent accountability, Method
     and limits. The sector table has a row for each of the 16 sectors. Every log entry has a name and a
     time.
   - On a fresh training mission, after steps 2 to 4 with D-22: "Person found in sector C3", **Recall 2
     teams** (C3 and C2), "Drone sweep: 6 of 6 waves flown." and "Correct decisions" 1 of 1.
6. **Start a real mission.** One mission runs per project, so use another project, or reset first (see
   Clean up). On the start screen click **Start a real mission**, enter a mission name, your own last
   known point, a search radius (250 m to 10 km) and a typical travel distance, then click **Start real
   mission**.
   - Expect: a 40 × 40 cell map in 25 sectors around your point (5 × 5, your point inside C3, so the first
     job is one sector, not a tie), with no detections yet. Real missions
     are labelled `sightline-mission`.
   - Optional: **More**, then **Import detections**, and paste CSV lines `lat, lon, confidence, note`
     from any person detector (or GeoJSON from CalTopo or SARTopo). Each row becomes a detection issue
     to review; bad rows are skipped with a reason. **Try a sample real mission** on the start screen
     does the same with 8 sample detections at a public trailhead, over 12 made-up sample segments.
   - Optional: **Segments from CalTopo or SARTopo (GeoJSON, optional)** on the start form takes a paste
     or a .geojson file of the segments your team drew. Each polygon becomes a sector with its own name
     and real area (2 to 40 segments, at most 20 km across); points and lines are left out with a note.
     The map then covers the segments, each 40 m to 70 m map cell counts toward the segment holding its
     centre, and ground outside every segment starts with no chance of its own.
   - Optional: **Analyse a photo** (a card under **Review** in **Full console**, or **More**, then
     **Analyse a photo**): choose an aerial photo, wait for the boxes (about 15 s for a 12 MP photo),
     pick the hits and a position, and add them as detections to review. Checked live in Jira on Dec 18,
     2026: **Try it on a sample aerial photo** gave 6 boxes in 19 s, and **Add 6 hits** created 6
     detections for review.
   - **More** then offers **End mission**: it keeps every issue as the record and removes the map, and
     only the person who started the mission can use it.

**Clean up:** open **More** at the top, click **Reset mission**, then **Delete and reset**. The
issues the training mission created are deleted, with the mission's stored state. Sightline deletes only issues it
recorded when it created them for this mission; an issue that only carries the label or a copied Sightline property is kept.

### Also try

Do these before step 5 (Person found ends the search), or after a reset and a fresh start. Their
numbers depend on what you did before, so none is given.

- **Plan several teams.** In **Where to search next**, open **Plan several teams**, keep **3**, click
  **Plan 3 teams**, then **Assign all 3**. The picks are the sectors where a team is most likely to find
  the person; each later pick's numbers assume the teams before it find nobody (that raises them but
  does not change the order). Each shows the chance the person is there now and the chance they are
  there if earlier teams find nobody; sectors with a team out are skipped. In Rovo, "I have three teams,
  where should they go?" gives the same plan as a table whose column names are fixed by the app; Rovo
  asks for approval before it creates the assignments. Optionally type **Team sizes** ("Team A 4 people,
  Team B 2 people") and **Hours** first: the plan then says which team goes where (the biggest to the
  sector with the highest chance here now), the POD each can expect there from the coverage model
  (1 - e^(-W/S), assumed sweep width 20 m, 1 km of track per searcher per hour, the walk in from the
  last known point at 3 km/h; all stated under the list), and the walk. The agent gives the same lines
  when you name teams and sizes ("Team A has 4, Team B has 2, we have 3 hours"). The pick order and
  table do not change.
- **What would change the plan.** The card under **Where to search next** tests the current plan. It
  names the cheapest search that could change the top pick, and which sector becomes pick 1 if nobody
  is found there (for example "A 20-minute hasty search of B3 at 30% is the cheapest search that could
  change the top pick: if nobody is found there, C2 becomes pick 1."), with its costing assumptions in
  small text; the recorded team searches the plan rests on, each with **Verify this search**; and only
  the questions whose answers change the plan (for example how many teams you have), or "Nothing else
  you could tell me changes this plan." **Check plan** says whether the approved plan still holds. In
  Rovo: "How solid is this plan? What would change it?"
- **Report from the field by comment.** On an open "Search sector" issue (in the browser or the Jira
  mobile app), add the comment `POD 70`. Usually within a minute: one comment starting "Sightline
  reply:" with the sector's chance before and now and the next sector; the issue moves to done.
  `POD 70 spacing 20 sweep 25` also works and adds the line "Team estimate 70% · coverage says 71.3%
  (sweep 25 m, spacing 20 m) · map uses 70%".

If something looks stuck, reload the page. If the sweep pauses, click **Resume sweep**.

## Why this exists

When someone is lost in the backcountry, a volunteer search manager decides where to send the next team
from drone photos someone has to look at, field reports arriving by radio, and which sectors have
already been walked and how carefully. That record is often spread across map tools, paper ICS forms,
radio logs and spreadsheets. The probability math that says where to look next has been standard in
search theory since Koopman's work in the 1940s; Sightline keeps it up to date from the record.

Sightline is not a replacement for CalTopo, SARTopo or D4H. It adds the record behind the map: a review
queue for drone detections, each decision and each team's POD tied to a Jira issue with an owner and a
time, and a probability map recomputed from that record after every result. **Export map** hands the
numbers to the team's own map tool.

North Shore Rescue in British Columbia is the motivating example; it is not a partner and has not used
this app.

## What it does

| Piece | What happens in Jira |
|---|---|
| Search map | A smooth heat surface of where the person may be, with two outlines: the smallest area holding 50% and 80% of the chance on the map. Under it, the ground: hillshade and elevation contour lines (every fifth line labelled in metres), and the elevation under the pointer. A real mission's terrain comes from public elevation tiles the page downloads (see Privacy and security); the training mission's comes from a file in the app. **What was searched** switches the surface to search coverage. |
| What the searches were worth | Once a team search is recorded, a strip under the status line shows the chance those searches would have found the person, measured on the starting map, beside the same searches sent out in map order (A1, A2, …): for example 9% against 0.8%. After the find, the banner adds which team went to the sector and which team map order would have sent there. A model figure for the mission's own map, not field evidence; drone sweeps and photo review are left out of both. |
| Training radio call | Training mission only: about 20 seconds after a team is sent to a sector holding a detection the reviewer confirmed and the training data labels a real person, the page shows a simulated radio call from that team with one button, **Mark person found**. It is labelled as simulated. |
| POD from a GPS track | Where a team's result is recorded, **Choose a GPX or GeoJSON track** (or the sample track) credits the search cell by cell along the path walked: each step sweeps a strip one sweep width wide, and a cell's POD is 1 − e^(−coverage), held at the 95% cap. Ground the team did not reach keeps its chance, GPS jitter while standing still is dropped, and a jump in the recording counts as a gap, not as ground walked. |
| Walking-time outlines | Under the map, **Rings: walking time** swaps the distance rings for outlines of how far an average walker gets from the last known point, off path, over the real terrain (5, 10 and 20 minutes on a small map; hours on a large one). Hovering a spot adds the walking time to it. Tobler's hiking function (speed 6·e^(−3.5·\|slope + 0.05\|) km/h, 0.6 of that off path, ground over 31° not walkable), quickest route over the elevation grid in sixteen directions: `src/lib/terrain.js`, tested in `test/terrain.test.js`. A model of open ground: it knows nothing of vegetation, water, injury or darkness. On its own it changes no number; the next row does. |
| Starting map on walking time | On a real mission, **Starting map by: walking time** (under the map, once the terrain has loaded) measures distance from the last known point as walking time over the terrain, not in a straight line: ground that is slow to reach counts as further away, so its chance falls and easier ground gains. The page computes the walking minutes to each map cell and sends them to the server, which stores them with the mission. The server never fetches terrain, so it cannot recompute them; it checks their count and range, that at least a quarter of the map is reachable, and that no cell is reached faster than 100 m a minute in a straight line (which refuses made-up times such as all zeros). When it was set shows beside the switch, in the agent's situation read and in the after-action report. Walking distance is minutes × the flat off-path speed, so flat ground gives the straight-line map; with distance rings, each ring keeps its share but a cell belongs to the ring its walking distance falls in. A cell that cannot be reached on foot keeps a small chance, never none. Every chance, pick and plan is recomputed with all recorded searches still applied; **distance** switches back. `src/lib/scenario.js` (`walkDistances`, `walkRingWeights`), `mission.setTravelBasis`, tested in `test/travel.test.js`. Not on the training mission (fixed map) and not an agent action: the agent cannot see terrain. Seen on the live sample real mission on Dec 19, 2026 (real elevation tiles, so the figures can shift a little between loads): Upper Creek Bench 6.9% to 3.4%, Cedar Flats 5% to 1.6%, Old Logging Road 4.2% to 6.5%, Trailhead Basin 24% to 28%; **distance** put every figure back. The same limits as the outlines apply, and it is a judgement call for the search manager, not evidence. |
| How far since last seen | A real mission can be started with **Last seen (hours ago)**. Once the terrain has loaded, the map draws a dotted line at the furthest a person could have walked over that terrain in the time since, and the line moves out each minute. Under the map it says how much of the map is inside. It is a limit on walking, not a statement of where the person is, and it does not change any chance on the map. The agent's situation read gives the same time, and the share of the map within a walk once the starting map has been set to walking time. Not drawn when the terrain cannot be loaded. |
| Move the last known point | When new evidence puts the person elsewhere (a confirmed sighting, a phone ping), the last known point is moved from the More menu, with a reason. Only the search manager in charge can. The starting chances are rebuilt around the new point and every recorded search is applied again; the sectors stay where they are. The point must be on the map. |
| Grid references | Positions can be given as decimal degrees, UTM (`10U 503712 5469345`) or MGRS / USNG (`10U EV 0371 6934`): pasted or typed into a latitude box on the page (converted on paste or on leaving the box, never mid-typing), or written in a field comment (`clue 10U 503712 5469345 glove by the creek`). An MGRS reference names a square; its middle is used. A UTM letter is read as the latitude band and must agree with the numbers; N or S that does not is read as the hemisphere. |
| Where and how the person was found | Marking the person found can record the exact position and their condition. Both go in the after-action report, the position also as UTM. A position far outside the map is refused as a likely typing mistake. |
| Team name and type | The team on an assignment can be named and typed (ground, dog, drone, vehicle, boat) from the sector's panel. Further teams can be added to the same sector (up to six) and taken off again; they share one combined result. The issue, the decision log and the after-action report then say who searched what. |
| Subject and briefing notes | **More** > **Subject and briefing notes**: the subject's description, the hazards and the radio channel. They go on every assignment and task issue created from then on, into the radio briefing the agent reads out, and into the after-action report. Each change is in the decision log. Only the search manager in charge sets them on a real mission. |
| Team check-ins | Every team out, on a sector or a task, has a check-in clock that starts when it is sent. When a team has not been heard from within the interval (30 minutes unless the search manager changes it, 10 to 240), **Needs you now** puts it first: "No contact with the team in B3 for 34 min". **Heard from them** logs the check-in, comments on the team's issue and starts the clock again. The page checks every 30 seconds while it is open; the agent's to-do list raises the same teams. |
| Log entries | **More** > **Add a log entry**: radio traffic, a phone call, a decision made off the page. Each entry is stamped with the time and who wrote it, shows in the decision log and is written into the after-action report. A mission keeps up to 100. Times in a report written from the page are in the writer's time zone, with the zone named; a report written through the agent uses UTC. |
| Planning point and last known point | **More** > **Move the last known point** either rebuilds the starting chances around the new point, or (box unticked) records the point only: the chances stay centred on the planning point, where the distance statistics are measured from, and the map shows the new point as its own marker. After a re-centring the map still marks the initial planning point. Both are in the decision log with the reason. |
| Two teams in one sector | A sector holds one team at a time. To split a sector between two teams, record the first team's result as an **Incomplete search** with the share of the sector it covered and its POD on that share, then assign the sector again for the second team and record its share the same way. Each team's POD is kept on its own assignment issue and the map credits each share separately. Two teams out in the same sector at the same moment are not tracked as two assignments; a route task can carry the second team meanwhile. |
| Operational periods | **More** > **Start a new operational period** numbers a new shift or day and records its objectives. The period and objectives show under the status line, go on every assignment and task issued in it, and each start is in the decision log and the after-action report. Only the person running the mission can start one. |
| Route and containment tasks | A team running a trail or drainage, or holding a trailhead or road junction, is added from the More menu. Each task has its own Jira issue, shows on the mission page until it is ended, and is in the decision log and the after-action report. Tasks give no search credit on the map. |
| Withdraw a wrong find | If the report that the person was found turns out to be wrong, the search manager in charge can withdraw it from the More menu. The search opens again with the map, searches and decisions as they were, and the withdrawn find stays in the decision log. |
| Recall a team early | A team called back before it finished (weather, injury, a better lead) is recalled with a reason from the sector's panel. No search result is recorded, so the map credits nothing, and the sector can be assigned again. |
| Suspend and resume | When a search stops without a find, the search manager in charge suspends it with a reason (More menu). No team can be sent until it is resumed, teams still out must be back first, and the after-action report records the suspension. |
| Hand over the mission | At a shift change the search manager in charge hands the mission to another project member (More menu). The handover is in the decision log. |
| Live updates | When anyone changes the mission (a teammate's click, an approval in Rovo chat, a team marked back on the board, a field comment), every open Sightline page in the project reads it again at once and says what changed, without waiting for its 10 second poll. Forge Realtime on a per-project, token-secured channel: the message says only that something changed, never what, and each page reads the mission through its own permission-checked resolver. If live updates are unavailable the poll still catches up (`src/backend/live.js`, `test/live.test.js`). |
| Detections | Each drone detection is a Jira task with the photo crop attached, its id, sector and mission kind in an issue property, and the labels `sightline` and `sightline-detection`. |
| Review | Person / Not a person / Unsure from the **Review** card (buttons or P, N, U), the issue panel or the agent. Each decision adds a comment saying who decided and the effect on the map, sets a decision label, and moves the issue: confirmed and dismissed to a done status, unsure to in progress. The card says what a call does before it is made ("Not a person moves B3 from 13% to 9.8%"). |
| Field reports | Sightings and clues become issues, placed by clicking the map or typing coordinates. A credible lead puts its sector first; a dismissed report gives no search credit, because nobody searched there. |
| Assignments | "Search sector B2" is a Jira task assigned to its creator, moved to in progress, and linked to the undecided detections and reports in its sector (up to 10). Its description is a team briefing in the fields of an ICS 204 assignment list. Recording the team's POD (30, 50, 70 or 90%) updates the map and moves the issue to done. If someone drags it to Done in Jira, Sightline comments, marks the team as back and asks for the POD; the map waits for the POD. A sector can be searched again. |
| Debrief | The assignment issue also lists what the team reports on return (the debrief part of a BC ICS 204): completed or incomplete, POD, clues found, ground not covered or hazards. Where the POD is recorded, **Incomplete search**, **Clues found** and **Not covered or hazards** are optional; an incomplete search counts at the POD the team gives for the part searched. The debrief goes into the Sightline comment on the issue, the decision log and the after-action report, and the Rovo action `record-search-result` takes the same fields. Left empty, recording a POD works exactly as before. |
| Starting chances | Real missions: **More** > **Starting chances**. Each planner rates every sector or segment from 1 (least likely) to 9 (most likely); Sightline turns each planner's ratings into shares and averages them (the proportional consensus method). When every planner also rates the rest of the world, that sets how much of the chance lies off the map. Inside a sector the chance still leans towards the last known point. It can be set again later: every search, photo answer and report already recorded is applied to the new starting chances. Who set it, when, and each planner's ratings are kept, and **Where this number came from** names the consensus as the start. No sector can be rated 0, because a sector with no starting chance could never gain one. |
| POD from effort | **From spacing…** takes track spacing and an effective sweep width in metres and gives coverage POD = 1 − e^(−W/S) (Koopman's random-search formula), held at the 95% cap: 20 m spacing with a 25 m sweep width is 71.3%. With a team estimate as well, the map uses the lower and both are kept: "Team estimate 70% · coverage says 71.3% (sweep 25 m, spacing 20 m) · map uses 70%". The sweep width is the team's estimate; Sightline never guesses it. |
| Recommendations and plans | **Where to search next** ranks sectors by probability of success: the chance a team at 60% POD finds the person there, summed over the sector's cells as POA × the POD the team can still add under the 95% cap. Far from the cap that is POA × 60%; in a sector already searched to 90% a 60% team adds only 50%, so a heavily searched sector ranks below a less searched one with the same POA. It is the same credit the map records when the team reports back. Sectors within 0.05 percentage points of each other are tied; a tie goes to the sector nearer the last known point (shorter travel), then by name, and the page says "Tied with N other sectors at X%" with the reason. It shows the top sector with two alternatives. Confirmed people and credible leads come first until a team has searched there. **Plan N teams** (2 to 4) takes the top N of that ranking (a confirmed lead first). Assuming the earlier teams find nobody cannot reorder the rest, because a miss in one sector raises every other sector by the same factor; it is used for the numbers: each pick shows its chance here now, its chance here if earlier teams find nobody, the chance that team finds the person if earlier teams find nobody, and the running chance for the plan. **Assign all N** creates the assignments. |
| What would change the plan | A card under **Where to search next** (and the agent's `stress-test`) tests the plan by rebuilding the map from the mission's own looks, changing one input on a copy and re-planning; only changes to the plan's order are reported. **Fragility**: each recorded team search is retested at the lower cross-check figure when the team gave spacing and sweep width, else at 0.6 × the reported POD ("The plan rests on B2's 70%: if that search was nearer 42%, B2 would be pick 3 instead of A2"), with **Verify this search**. **Cheapest deciding search**: every free sector at 30, 50 and 70% POD, costed as the walk in at 3 km/h plus the hours a team of 4 needs (POD = 1 − e^(−W/S), 20 m sweep width per searcher, 1 km of track per searcher per hour; stated on the card); the cheapest after which, if nobody is found, pick 1 changes. **Questions that change the plan**: a team back with no POD (30% vs 90%), a report not judged, the team count (1 vs 6) and the hours (1 vs 12), kept only when the two ends give different plans, largest swing first. Writes nothing. |
| Check plan and the plan watcher | The first approved assignment carrying a plan's id (or **Assign all N** on the page) stores the plan. **Check plan** (the agent's `check-plan`) compares it with the best plan now: it holds, a write did not land, or re-plan, with the one write to approve. The hourly job, issue updates and field comments run the same check and post at most one comment on the affected assignment ("... Proposed only; nothing changed."), at most once every 3 hours per assignment and never the same re-plan twice; the watcher never writes to an assignment. |
| Verification searches | **Verify this search** (the agent's `create-assignment` with `verify`) creates a new assignment for a sector already searched, labelled `sightline-verify` and linked to the earlier assignment. A sector with no recorded search is refused. |
| Field reports by comment | Forge panels do not show in the Jira mobile app, but comments do. On an assignment issue: "POD 70" (or "searched 70%"), "spacing 20 sweep 25", both together, "clue 49.3712,-122.9441 glove by the creek" or "sighting 49.37 -122.94 what was seen"; on other issues the line starts with "sightline" or "#sl". Sightline records it as that person and answers with one comment. Only someone with Create issues, Edit issues and Transition issues can record; comments on an earlier mission's issues are refused; a comment delivered twice is recorded once; comments by apps are ignored; a POD other than 30, 50, 70 or 90 gets help, never a rounded value. |
| Field reports in plain words | A comment with no command is read by Claude through the Forge LLMs `llm` module (the app picks the cheapest active Haiku in Forge's model list). Sightline records nothing yet: it replies "Sightline read this as: ... Reply "confirm" to record it". A "confirm" from someone who may change the mission records it through the same code as the commands. A number not written in the comment is dropped. A comment never marks the person found. At most one model call per issue per minute; a reading expires after 6 hours. If the model fails or is out of quota, a comment that reads like a report (a report word and a number) gets one reply saying it could not be read, nothing was recorded, and how to write it as a command; any other comment is left alone. |
| Probability map | A pre-rendered basemap (training) or a plain grid, terrain relief and elevation contours, a smooth heat layer resampled from the 40 × 40 cell grid with outlines round the smallest areas holding 50% and 80% of the chance, sector lines, detections, reports, the last known point, distance rings, a scale bar and a north arrow. Layers: **Where they may be** and **What was searched**. |
| Person found and report | **Mark person found** records who marked it, the sector, the lead, the time from mission start, the teams sent and the effort so far, and ends the search. **Recall N teams** comments on each open assignment and moves it to done without recording a result. **Write after-action report** creates an issue with the outcome, a sector table, leads, the training score, the last 60 log entries with who and when, agent accountability, and the method and its limits. |
| Training score | Each training detection carries its HERIDAL label, kept on the server until someone decides. Then the page says whether the call matches, and **Insights > Training score** gives correct decisions, people missed, false alarms, precision and recall. A reference from a different study is shown for comparison: about 59% precision and 68% recall for an average person searching whole photos by eye (quoted by Pyrrö, Naseri and Jung 2021, arXiv:2111.09406). Reviewers here judge the detector's candidates, so it is not like-for-like. Recall covers only people the detector flagged. Only each detection's first call counts. |
| Does re-ranking help? | A tab of **Insights** compares, exactly on this mission's starting map, re-ranking before each team against a plan ranked once and a grid sweep. It says the ranking rule is textbook and that this is a simulation, not field evidence. |
| Agent log | A tab of **Insights** lists every write made through the Search Coordinator agent, newest first: the time, the person who approved it in Rovo (the action runs as them), what it changed and its Jira issue. It also lists each write the agent was **held back** from, with the rule enforced in code that stopped it (for example "The search has ended" or "Sightline reports how well an area was searched, never that nobody is there"), under a summary such as "5 approved writes · 4 held back". A write declined on Rovo's approval card never reaches the app, so it is not listed. On Dec 19, 2026 a refused write (a second team for a sector that already had one) was stopped by the code as described; its row in this tab has not been seen live. |
| Where this number came from | Click a sector's chance under the map: a popover lists, in time order, the start, each drone pass, photo answer and team search that moved it, each with its Jira issue, ending at today's number. The agent's map, proposal and what-if answers cite the same issue keys from the same function. The popover was checked live on the clean site on Dec 19, 2026; on the demo site the agent named the same issues and steps in Rovo chat. |
| Who can go | **Who can go** and the agent's `get-available-searchers` list people the search manager could send, with their open Sightline assignments, from the user's Atlassian teams in the Teamwork Graph or, failing that, Jira's assignable users, and say which. App and bot accounts are left out, and so are team members Jira cannot assign issues to in the project (named in a note; if that check fails, the list is shown unchanged). It never says someone is free or on shift. |
| Handover, export, import | **Handover** shows what happened in the last 2, 6, 12 or 24 hours. **Export map** gives GeoJSON (sectors with POA, POD and assignment, last known point, detections, reports, find), built in the page. **Import detections** (real missions) takes CSV or JSON from any person detector, or GeoJSON from CalTopo, SARTopo or a GIS tool, up to 50 at a time; bad rows are skipped with a reason. A one-click sample real mission at a public trailhead imports 8 sample detections the same way. |
| Analyse a photo | Real missions only (the training mission has its own detections). A person chooses an aerial photo; the person detector from the earlier Sightline project (YOLO11s trained on HERIDAL, int8, 10.4 MB, shipped with the app) runs in the browser with onnxruntime-web, in 1024 px tiles: about 15 s for a 12 MP photo on one thread. The photo is not uploaded. The page shows the boxes and a close-up of each hit; the person picks the hits and one position (the photo file's GPS, the last known point, a sector centre or typed coordinates), and **Add N hits to the mission** sends only the file name, photo size, that one position, the scores and the pixel boxes, through the same import as **Import detections**. Every hit becomes a detection that needs a person to review, all at the photo's position, not each person's. No accuracy claim: in a spot check on 6 HERIDAL test photos it boxed all 16 labelled people and drew 9 other boxes. **Try it on a sample aerial photo** runs the same detector on a bundled HERIDAL test photo (CC BY 3.0, recompressed to 1.5 MB, no GPS; 5 labelled people, all boxed, plus 1 other box), so anyone can try it without a photo; the page labels it as not part of the mission's search area, and if its hits are added they get the position chosen by hand and say they came from the sample photo. Checked live in Jira on Dec 18, 2026 (app 6.23.0, clean test site): the sample photo gave the same 6 boxes in 19 s, and **Add 6 hits** created 6 detections for review. Times on other computers and photos will differ. Reachable from a card under **Review** in **Full console**, from **More**, and from the **Import detections** dialog. |
| Distance rings | On a real mission the manager picks who is missing (hiker, hunter, child 4 to 6 or 7 to 9, person with dementia, despondent person) and Sightline fills the distances within which 25%, 50%, 75% and 95% of such subjects were found, from Koester's published ISRID figures (as reproduced in Sava et al. 2016 and the IGT4SAR toolbox). Sava et al. (2016) scored their own distance-ring model on these figures at 0.78 on 376 real cases, where a uniform map scores 0; Sightline's grid version of it has not been scored. Rings that reach past the map are not squeezed onto it: the share beyond stays outside the map, so a hiker on a 10 km map starts at 71% on the map, not 90%. The manager can type their own rings instead. Every chance cites the source in its receipt. |
| Pre-flight check | The start screen checks that you can browse, create and transition issues, that the project has a usable issue type and a Done status, and gives one fix for anything missing. |
| Overdue reminders | An hourly job comments on the assignment of a team out over 3 hours with no result: one comment per assignment in each 3-hour window while the team stays out, none after the find. It also creates the issues of training sweep waves that fell due (every read already counts those waves on the map and in the lists, without writing). |
| Mission Brief | While the quick start runs, a mission opens on the map large, one plain sentence built from the mission data and one button. Panels unlock as the steps happen, each with a short "New" outline, and the sentence and button follow the step. **Full console** in the header shows every panel (kept per browser); **Guided view** brings the brief back. Hiding or finishing the quick start shows every panel, and a real mission with no photos starts at the assignment step. With reduced motion, panels appear without sliding. |
| Less text on screen | The status line is one sentence ("15 min in · nobody out · 27% search effort · 35 photos to check"); each figure opens its detail in a popover with a button to go there. The map's explanations, marker legend, last known point, area and the probability outside the map share one **?** button in the map header. Hovering a sector gives one line ("B3 · 11% chance · searched 40% · trail and creek run through it"). Map and photo credits fold into one line and show in full on hover, focus or click. A review answer lands on the map: the photo's sector flashes and the change in its chance floats over it. |
| Replay of this session | A scrubber under the map plays back the probability map as this browser tab saw it (up to 24 snapshots kept in the tab's session storage). It is labelled "Replay of this session" and does not replay the whole mission. |
| Live page and layout | The page checks the mission every 10 seconds while open and idle, and again as soon as you come back to it (the page gets focus or its tab becomes visible), so a Rovo approval, a board drag or a teammate's review shows up with the map moving and a note. The header has a mission clock and the status sentence; below it **Quick start**, the map, **Needs you now**, **Review**, **Where to search next** (with **What would change the plan**), **Mission record** (Sectors, Detections and reports, Decision log) and **Insights**. In **Full console** while the quick start is unfinished the page stays calm: **Insights**, the extra **Mission record** tabs and the details of a shift plan are folded behind one-line **Show** rows, and the quick start's **Next** button scrolls to the control for the next step and highlights it. Hiding the quick start opens everything. **Focus mode** (on by default while the quick start leads) outlines the panel for the current step and dims the rest; dimmed panels stay clickable. Toggle it with **Show everything** / **Focus** on the quick start strip; the choice is remembered per browser (checked live on the second site, Dec 18). **More** holds Handover, Export map, Import detections and Analyse a photo (real missions), Write after-action report, and Reset or End mission. |
| Accountability | Review and result comments are posted as the person who acted; where Forge cannot act as them, the app posts with their name in the text. The decision log marks entries "(from a field team comment)" or "(through the Rovo agent)", and the report counts actions by channel and names who approved each agent action. |
| Reusable pieces | A `rovo:skill` (skills/search-theory/SKILL.md) teaches any Rovo agent the rules this app follows. |

Every action on the page and the issue panel first checks the signed-in user's permissions in the
project, as that user: viewing needs Browse projects, changing the mission needs Create issues, Edit issues and Transition issues
(a decision changes an issue's labels; recording a decision or a search moves an issue between statuses), giving an
assignment to someone else also needs Assign issues, and resetting a training mission also needs Delete issues. Jira's
answer is kept for a minute per person, so a page that polls asks Jira once a minute. Workflow steps (assignee, status changes, links) are
best effort: where one is not possible, it is skipped and the mission carries on.

### The Search Coordinator agent

One row per Rovo action in `manifest.yml` (22). Nine actions write; thirteen only read. Each has a button or view
on the Sightline page. Every action is also run by the permission and wording checks in
`test/agent-eval.test.js`; the last column names the test files that check what the action returns
(files in `test/`, without `.test.js`).

| Action | What it does | Read or write | Approval | On the Sightline page | Tests |
|---|---|---|---|---|---|
| `get-situation` | Mission summary: last known point, sweep progress, detections by decision, confirmed sightings, top detections needing review, assignments, teams sent, effort so far, and the recommended next sector with its reason, and the plan's `fragility`. | Read | None | The page itself: **Where to search next**, **Sectors**, **Review** | `agent-eval`, `demo-replay`, `walkthrough-fixes`, `consent` |
| `get-detections` | Detections and field reports, filterable by decision, with confidence, sector, location, and distance and direction from the last known point. Can put first the pending photos whose Not a person call would lower their sector's chance the most. | Read | None | **Review** card and **Detections and reports** table | `impact` |
| `get-probability-map` | Every sector's POA and cumulative POD, most likely first, with any open assignment and the probability outside the map. | Read | None | **Search map** and **Sectors** table | `agent-eval` |
| `propose-assignment` | The best next sector for a team of a given POD (default 60%), with the reason in numbers and two alternatives. | Read | None | **Where to search next** | `agent-eval`, `mission` |
| `plan-teams` | Where to send 1 to 6 teams at once (default 3; a count outside 1 to 6 is held at the nearest end and the result says so): for each pick, the chance here now, the chance here if earlier teams find nobody, POD so far, that team's chance of a find and the plan's running total. With optional `teamNotes` ("Team A 4 people, Team B 2 people") and `hoursAvailable`, also `teamAdvice`: which team goes where and the POD it can expect, from the coverage model with its assumptions stated. Creates nothing. | Read | None. The prompt tells the agent to offer the assignments and create them only if the user agrees. | **Plan N teams** (2 to 4), with the optional **Team sizes** and **Hours** fields | `agent-eval`, `mission`, `plan`, `demo-replay`, `team-advice` |
| `plan-shift` | Plans the next shift in one read, composing the other reads: up to three pending field reports, or photos whose decision would move a sector's chance by 0.5 percentage points or more (otherwise no list, and a line saying why), where to send 1 to 6 teams (default 3, the same count rule as `plan-teams`) with a radio briefing for each sector, teams back and needing a POD, and a numbered list of the writes to approve (`create-assignment` with its sector, never a decision). Takes the same `teamNotes` and `hoursAvailable` for `teamAdvice`. Also returns the plan's `fragility`, `cheapestSearch` and `questionsThatChangeThePlan`, and a `planId` in every listed write. Writes nothing. | Read | None. The prompt tells the agent to present the plan, then ask before each listed write and run them one at a time. | **Plan the shift** in **Plan several teams** (same **Team sizes** and **Hours** fields), with **Assign all N** | `plan-shift`, `agent-eval`, `team-advice` |
| `create-assignment` | Creates the assignment issue for one sector, assigned to the user or to a person named from `get-available-searchers`. For another person the agent passes the name with the account id, so Rovo's approval card shows the assignee's name as well as the account id (Rovo sets the order of the inputs on the card); a name that does not match that account in Jira is refused. With `planId` it records the approved plan for `check-plan` and the plan watcher; with `verify` it creates a verification search of a sector already searched, labelled `sightline-verify` and linked to the earlier assignment. | Write (`CREATE`) | Rovo approval card | **Assign a team** (sector panel), **Assign a team to** (top sector), **Assign all N**, **Verify this search** | `agent-eval`, `mission`, `accountability`, `plan-sensitivity` |
| `stress-test` | What the plan rests on and what would change it: the recorded team searches whose overstated POD would reorder the plan, the cheapest search that would change pick 1 (and one that would change nothing), and only the questions whose answers change the plan. | Read | None | **What would change the plan** card under **Where to search next** | `plan-sensitivity`, `agent-eval` |
| `check-plan` | Whether the approved plan still holds, a write did not land, or it should be re-planned, with the one write to approve. | Read | None. The write it names goes through `create-assignment` and its approval card. | **Check plan** on the same card | `plan-sensitivity`, `agent-eval` |
| `mark-person-found` | Records that the person was found, from a detection, a report or a sector. Ends the search and comments on the detection's issue. | Write (`UPDATE`) | Rovo approval card. The prompt tells the agent to ask where first if the user did not say. | **Mark person found** in the header, then **Mark person found** in the dialog | `agent-eval`, `mission`, `accountability` |
| `record-decision` | Records confirmed, dismissed or unsure on a detection or report, by id or issue key. | Write (`UPDATE`) | Rovo approval card | **Person** / **Not a person** / **Unsure** in **Review** (**Credible lead** / **Not credible** / **Unsure** for reports) | `mission`, `accountability`, `consent` |
| `record-search-result` | Records a returned team's POD estimate (30, 50, 70 or 90%), its track spacing and sweep width, or both, for a sector or assignment issue. With both the map uses the lower. Closes the assignment and reports how the sector's probability moved. | Write (`UPDATE`) | Rovo approval card. Any other POD is refused, and the prompt tells the agent to ask which of the four is closest. A spacing without a sweep width is refused. | **30%** / **50%** / **70%** / **90%** and **From spacing…** in the sector panel or in **Needs you now** | `agent-eval`, `mission`, `demo-replay`, `coverage` |
| `brief-team` | A radio-ready briefing for one sector: location and distance from the last known point, area, POA, POD so far, detections and reports to check first, and how to report back. | Read | None | **Team briefing** in the sector panel | `agent-eval`, `mission` |
| `get-next-steps` | The search manager's to-do list, most urgent first: teams back and waiting for a POD, teams out longer than expected (3 hours by default), leads with no team, strong detections not reviewed, and the next sector (with the cheapest deciding search when the top two sectors are tied). Each item names the action that does it. | Read | None. The prompt tells the agent to offer the first item; each write still needs approval. | **Needs you now** and its **Full to-do list** | `agent-eval`, `walkthrough-fixes`, `triggers-automation` |
| `what-if` | Tests a plan without recording it: if a sector is searched at a POD and nobody is found, how each sector's chance moves and whether the top pick changes. | Read | None | **What if searched?** in the sector panel | `agent-eval`, `mission` |
| `get-handover` | Shift handover: what happened since a time (default 12 hours), how each sector's probability and POD moved because of it, teams still out and what waits for review. | Read | None | **More**, then **Handover** | `agent-eval`, `mission` |
| `get-available-searchers` | People the search manager could send, with open Sightline assignments, from the Teamwork Graph or Jira's assignable users. Says which. Never says anyone is free or on shift. | Read | None | **Who can go** in **Where to search next** | `twg` |
| `report-sighting` | Files a field report (sighting or clue) at a latitude and longitude, or in a named sector when no exact position is known (placed at the sector's middle, and the report says so). | Write (`CREATE`) | Rovo approval card | **Report a sighting or clue**, then **File report** | `agent-eval`, `accountability` |
| `recall-teams` | After the person is found, recalls every team still out. No search result is recorded for them, so the map does not change. Refused while the search is on. | Write (`UPDATE`) | Rovo approval card | **Recall N teams** on the found banner | `agent-eval` |
| `write-after-action-report` | Writes the after-action report issue. | Write (`CREATE`) | Rovo approval card | **Write after-action report** (in **More**, or on the found banner) | `agent-eval` |
| `add-task` | Starts a route or containment task (a team following a trail, drainage or road, or holding a point) as a Jira issue. Logged and reported; gives no search credit on the map. | Write (`CREATE`) | Rovo approval card | **Add a route or containment task** (in **More**) | `agent-eval` |
| `end-task` | Ends a route or containment task with what the team reported, and closes its issue where the workflow allows. Gives no search credit on the map. | Write (`UPDATE`) | Rovo approval card | The task's close button on the **Teams** view | `agent-eval` |

The write actions are declared with the `CREATE` or `UPDATE` verb, so in Rovo chat Rovo asks the person
to approve them ("Please review", **Confirm selected**) and nothing runs before that. Rovo may group
several writes in one card. Every action checks first, as the signed-in user, that they can browse the
project (and create issues, for writes), because the agent's inputs come from a language model. An
input left blank (empty, spaces, or the text "null" or "undefined") counts as not given, so for example
a blank project key falls back to the project the user is on. The
prompt tells the agent to use the actions and never invent numbers, to give its reasons, to propose and
wait for approval, and never to say that nobody is in an area. After each answer it suggests up to
three follow-up questions built only from sectors, issue keys and numbers already in the answer.

### Sightline as an MCP server (Preview)

The same read actions are offered to any MCP client, such as Claude Code, through one `rovo:mcp` module
(`sightline-mcp`). It lists 13 actions, all with the `GET` verb: `get-situation`, `get-detections`,
`get-probability-map`, `propose-assignment`, `plan-teams`, `plan-shift`, `stress-test`, `check-plan`,
`get-available-searchers`, `brief-team`, `get-handover`, `get-next-steps` and `what-if`. The nine actions that
write (create an assignment, record a decision or a search result, mark the person found, and so on) are not
on it, so a write still reaches Jira only through Rovo's approval card or the app's own buttons. A test
(`test/agent-eval.test.js`) fails if any tool on the server is not a `GET` action.

Each call runs as the person who signed in and goes through the same project access check as the agent
actions. Exposure is off by default: a site admin turns the tools on under Atlassian Administration >
Apps > Sites > the site > Connected apps > Sightline. The address is
`https://mcp.atlassian.com/forge/d7ee1c40-3475-4d56-b5b4-24a73b1bd969`. In Claude Code:
`claude mcp add --transport http sightline <address>`, then `/mcp` to sign in. Checked live on Dec 21, 2026:
`get-situation` for the sample mission in project KAN on the cleantest site returned its 8 detections,
the Trailhead Basin pick and the 0% searched so far, and wrote nothing.

## How it works

![Sightline architecture: Jira surfaces, Forge functions, and where data is kept](docs/architecture.png)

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

- Everything runs inside Forge, with no remote backend. The manifest declares one `permissions.external`
  address, the public terrain tiles the page downloads for a real mission's map (see Privacy below); the
  issue panel's icon is Atlassian's standard Forge icon on developer.atlassian.com, which Jira loads.
  Plain-words field reports are read through Forge LLMs, which the Forge platform provides.
- The project page is a Custom UI React app in `ui/`, built with Vite to `ui/dist`, which is committed.
  The training basemap is two pre-rendered images bundled with the page, so no map tiles are fetched.
  The issue panel is UI Kit.
- The training mission's detections, frame footprints and photo crops are bundled
  (`src/data/training-mission.js`), so the replay works on any site.
- State lives in Forge storage, keyed by project: one mission record, one record per detection or
  report, one per sector assignment, read by key. The probability map is not stored; it is recomputed
  from these records on every read.
- Jira is the record: standard Jira tasks with labels and issue properties; no custom fields, issue
  types or project setup.

**Forge modules:** `jira:projectPage`; `jira:issuePanel`; `rovo:agent` using 22 actions (22 `action` modules); a `rovo:skill` (skills/search-theory); a `rovo:mcp` module (`sightline-mcp`, the 13 `GET` actions); `trigger` modules on `avi:jira:updated:issue` (two: the board trigger and the plan watcher) and `avi:jira:commented:issue`; an hourly `scheduledTrigger` (overdue reminders, sweep waves and the plan watcher); and an `llm` module (`field-report-reader`).

**Scopes:** `read:jira-work`, `write:jira-work`, `read:jira-user` (display names, and assignable users for Who can go), `storage:app`, and `read:graph:user:atlassian` and `read:graph:team:atlassian` (read-only: the user's Atlassian teams and their members, for Who can go).

### The search model

The map is a grid of cells, each holding the probability that the person is in it (probability of area,
POA), plus the probability they are outside the map. A real mission's starting map falls off
exponentially with distance from the last known point, holding 90% inside the map.

The training mission's starting map is a **scenario assumption** made by the scenario author, not
lost-person statistics: weight = exp(−d / 250 m) × (1 + 2·exp(−t / 40 m) + exp(−c / 50 m)), where d is
the distance from the last known point, t the distance from a trail corridor traced from the basemap
and c the distance from a creek drainage the author drew (the basemap shows no streams). It is
normalised to hold 90% inside the map, as a real mission's does. Both features are drawn on the
training map, and **Why is the starting map this shape?** under the map says the same. The features
and weights are in `scripts/build_training_mission.py`. They give the training story a map a planner
would recognise (more probability along the route and the drainage) and make exact ties among the
top sectors unlikely.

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

Updates commute, so the order decisions arrive in does not change the map. A cell never reaches zero,
which is why Sightline reports cumulative POD per sector instead of saying nobody is there.

## Testing

`npm test` (Node 22 or later) runs 556 tests with Node's built-in test runner, against in-memory stand-ins for Forge
storage and the Jira REST API (`test/helpers/fake-forge.js`), so no Jira site is needed.

- **Search map and real-mission maps** (`searchmap`, `scenario`): the map always sums to 1; a known
  case matches Bayes' rule by hand; searches commute; a cell never reaches zero below POD 1; coverage
  POD follows 1 − exp(−W/S); the prior holds 90% and peaks at the last known point; the training
  prior is labelled a scenario assumption and its four central sectors do not tie.
- **Published worked examples** (`published-examples`): the map arithmetic reproduces three worked
  examples from J. R. Frost's "The Theory of Search" (U.S. Coast Guard, 1996, sections 2.5, 2.8 and
  2.9): cumulative POD 0.88, 60% dropping to 15%, and cumulative POS 0.66. This checks the arithmetic,
  not how the app performs in a real search.
- **Plans and credit** (`plan`): each team goes to a different sector; the running chance is exact and
  never falls; one photo credits a shared cell once; repeated looks stay under the cap.
- **Mission flows** (`mission`, `walkthrough-fixes`, `review-fixes`, `waves`): assignments, decisions,
  the board trigger, person found, the report, reset, concurrent assignment of one sector, sweep waves
  released once, and a site where transitions, assignees and links all fail.
- **Agent** (`agent-eval`, `consent`, `accountability`, `twg`, `triggers-automation`, `team-advice`): blank inputs treated as not given, team sizes and hours, every action's
  permission check, refusals, the POD-only wording check across all twenty agent actions, and the
  actions called with no signed-in user. Each row of [docs/AGENT_EVAL.md](docs/AGENT_EVAL.md)
  says how it is checked: by unit tests spread across these files (most in `agent-eval`), by a live check, or both.
- **What would change the plan** (`plan-sensitivity`): fragility, the cheapest search that could change
  the top pick and the questions match the pure functions on the mission's map; `stress-test` and `check-plan` write nothing;
  check-plan's holds, write-missing and re-plan cases; verification searches; the plan watcher comments
  once and the hourly and issue-updated triggers run the same check.
- **Page logic** (`ui-brief`, `ui-focus`, `ui-status`, `ui-replay`): which panels the Mission Brief
  shows at each step, Focus mode, the one-sentence status line and the session replay's snapshots.
- **Field reports** (`fieldcomment`, `llm-fieldreport`, `llm-model-pick`, `coverage`): commands, the
  plain-words read-back and "confirm", numbers not in the comment dropped, quota and timeout.
- **Training score**: labels never reach the page before a decision; only the first call counts.
- **Other**: pre-flight, overdue reminders, distance rings, review impact, GeoJSON in and out, the
  sample mission, the strategy card, page status counts, effort measured in team-hours, and a moving
  subject (`effort`, `strategy`).
- **The demo replay** (`demo-replay`): the five quick-start steps and their numbers, and the training
  mission's **Insights > Does re-ranking help?** figures (11 / 13 / 14 teams to reach 50%).

**Does the recommendation help?** (`strategy`): an exact comparison of three ways to send teams at POD
0.6, one sector per team. *Sightline* re-ranks on the updated map before every team; *static* ranks
sectors once by starting probability; *sweep* goes A1, A2, … D4. The chance of a find is computed
exactly from the map, not sampled:

| Scenario | Found after 8 teams: Sightline / static / sweep | Teams to reach 50%: Sightline / static / sweep |
|---|---|---|
| 1 km radius, 400 m travel distance | 40.3% / 38.8% / 27.0% | 12 / 13 / 14 |
| 1 km radius, 150 m travel distance | 67.2% / 50.7% / 27.0% | 5 / 7 / 11 |
| 2 km radius, 1500 m travel distance | 33.4% / 33.4% / 27.0% | 15 / 15 / 15 |

The static plan never searches a sector twice (it works down its list once), while re-ranking
may send a team back to a central sector that was already searched; much of Sightline's gain comes from
those repeat searches. In these scenarios re-ranking never fell behind either fixed plan. It helps most when the subject
probably stayed close, and hardly at all when the starting map is nearly flat. 10% of the probability
is outside the map, which no plan can find. This is a simulation, not field evidence. With the person
drifting 10% per team into neighbouring sectors, which the map does not model, Sightline was at most
0.2 percentage points behind the plan ranked once.

**Checked live** on a Jira Cloud site: the training mission from start to reset, decisions from the
page, the panel and Rovo, assignments and POD, field reports, a real mission, the after-action report
and End mission. On Dec 18, 2026, in a team-managed project that had never run Sightline: the
redesigned page, the coverage POD on the page, plain-words field reports and "confirm", **Ask the
Coordinator**, the follow-up suggestions, and the agent assigning, briefing and recording a result,
each write behind Rovo's approval. Also on Dec 18, 2026: asked "Is B2 clear?", the agent explained that
search theory never declares an area empty and gave B2's POD (81.7%) and POA (2.8%); a three-team plan with named
assignees gave three separate approval cards, each showing the assignee's name, and created one
assignment for each person; the page's **Plan the shift** button; and, on an assignment issue, the
"Coordinator proposes" block in the reply to a `POD 70` comment and the `assign C1` comment command.
The **Agent log** tab (Dec 18, 2026): on a fresh site it shows its empty state; on the demo site it
lists the 5 writes made through the Rovo agent, each with the person who approved it and its issue.
`plan-shift` through Rovo chat (row 15 of docs/AGENT_EVAL.md, rechecked on build 7f1b105): Rovo showed
the plan's fixed-column table as given, with only "Chance here now" called the sector's POA.

**Clean install on a second site** (Dec 18, 2026): a new free Jira site in dark theme, with a new Kanban
project. Installed from the share link with no setup; the six pre-flight checks were green; then Start
the training mission, review a detection, assign a team (the issue was created) and record 70% POD (the
sector's chance dropped and the others rose). On build 7f1b105 the same site showed the loading state at
once instead of a blank frame, and the dark-theme map. Later on Dec 18, 2026, on the same site (dark
theme, narrow pane): the Mission Brief's headline and one-sentence status line rendered, and the
**What would change the plan** card rendered under **Where to search next** with the cheapest search
that could change the top pick (a 20-minute hasty search of B3 at 30%, after which C2 becomes pick 1 if
nobody is found) and the team-count question.

**Rovo, Dec 18, 2026** (main demo site, training mission LEO, app 6.20.0): asked how solid the plan is
and what would change it, the agent called `stress-test`, quoted its fragility lines, the cheapest
search that could change the top pick and two questions with the app's numbers, and wrote nothing.
Asked to check the plan with none approved, `check-plan` answered the no-plan case ("No approved plan
is on record…").

**Checked live on the page, Dec 18, 2026 (clean test site, a sample real mission, app 6.24.0):** after
**Plan 3 teams** and **Assign all 3**, **Check plan** said "Plan holds: The plan approved at 06:12 UTC holds:
B2, C2, C3 are still the best sectors for the teams out, a 24% chance of a find (24% when approved)."
A **Not a person** answer in Review slid the card away, showed "I-01 Not a person → map B3" and loaded the next
photo.

**Not yet checked live:** `check-plan`'s re-plan case (through Rovo or **Check plan** on the page), the plan
watcher's comment, verification searches (**Verify this search**), the **Replay of this session** scrubber, the status line's popovers, the sector hover line,
the
`POD 70 spacing 20 sweep 25` comment command, the keyboard map, team sizes
and hours (`teamNotes`, `hoursAvailable`, the **Team sizes** field), reads counting sweep waves flown
before their issues exist ("issue being created"), and, on the second site, Rovo, a user who is not a
site admin, and Reset. The unit tests cover their backend logic.

## Limits

- The training data is real aerial test photos (HERIDAL) placed on a **simulated flight path** on a map
  of Mount Seymour, British Columbia. The photos were taken elsewhere, for research. No real person is
  missing.
- Sightline has not been used on a real search or in a field trial, and no search practitioner has
  reviewed it yet.
- The training mission replays detections bundled from the original
  [Sightline](https://github.com/Drivera0/sightline) project; it does not run the detector. On a real
  mission, **Analyse a photo** runs that project's detector in the browser, one photo at a time. Its
  output needs a person to review: it misses people and draws boxes around things that are not people,
  and it has no accuracy figure here (only a spot check on 6 HERIDAL test photos). Every hit from one
  photo gets the photo's single position, which can be 100 m or more from the person on a drone photo.
  It was checked live in Jira on Dec 18, 2026 with the bundled sample photo (6 boxes in 19 s; **Add 6
  hits** created 6 detections), not on a real drone photo of a search area. A real mission also works from field
  reports, team searches and detections imported from any detector's output.
- A dismissed photo detection credits nearby cells at a review POD of 0.9, which assumes a careful
  reviewer on a sharp photo. Under trees or in poor light a real review is worth less. A dismissed
  imported detection credits nothing: the app holds one point from another tool, not a photo's
  footprint, so it cannot say what ground was looked at.
- On CalTopo or SARTopo segments the ranking allows for size: the 60% planning POD is for a segment
  of average area, and a segment twice as large gets the POD the same effort would reach there
  (Koopman: 1 - exp(-coverage)). It does not allow for terrain, cover or travel time; Plan several
  teams does, when team sizes and hours are given.
- An incomplete search with a typed POD is credited across its sector at that POD times the share
  searched (a quarter, half or three quarters, as the team reports it). That spreads the credit evenly
  over the sector; only a GPS track puts it on the ground the team walked.
- The training drone sweep's POD (0.864 × coverage) is optimistic; see the search model.
- POD values are estimates entered by people. Without imported segments a real mission is a square grid
  (40 × 40 cells in 25 equal sectors, A1 to E5; the training mission has 16, A1 to D4); with them, chance is still counted per map cell, so a segment's edge
  is accurate to about one cell. The starting map falls off with distance (or follows distance rings),
  optionally weighted by the planners' ratings. The built-in rings cover seven subject categories in
  temperate terrain only, from published tables (not the full ISRID database), and treat distance alone, not
  terrain features. With **Starting map by: walking time** the ring distances, which are straight-line
  statistics, are applied to walking distance, which is usually longer: each ring keeps its share but
  covers less ground than the statistic describes, and neither hours missing nor the pull of downhill
  ground and drainages is modelled. It is a planner's option, off by default. The training map's trail corridor and creek
  drainage are the scenario author's assumption, not statistics. Recommendations assume a team POD of 60%.
- Team advice (from **Team sizes** and **Hours**) is a planning estimate on stated assumptions: a 20 m
  sweep width per searcher, 1 km of track per searcher per hour, a straight 3 km/h walk from the last
  known point. Terrain, cover and the subject change all three. The training sectors are small (about
  0.06 km²), so most teams reach the POD ceiling well within a few hours; the advice then says how long
  that takes and how much time is left.
- The Jira issues of sweep waves that fell due are created by the next page read from someone who can
  create issues, by a write action, or by the hourly job (Forge's scheduled triggers run at most every
  5 minutes; hourly also paces the overdue reminders). Read actions count those waves without writing.
- Plain-words field reports depend on Forge LLMs. A model can misread a comment, which is why nothing
  is recorded until a person replies "confirm".
- A real mission has one search manager in charge: the person who started it, until they hand it over
  (More, Hand over the mission). Only that person can suspend, resume or end it, or withdraw a find. If
  they leave without handing over, nobody else can; a Jira admin cannot override it.
- The last known point can be moved only within the map the mission started with. The map itself
  cannot grow or shift: evidence beyond its edge needs a new mission. A report from outside the map is
  refused for the same reason.
- One assignment per sector at a time. Up to six teams can be named on it, but they share one
  combined result: the map takes one POD for the sector, not one per team. Route (hasty) and
  containment tasks are tracked and logged but give no search credit and have no line on the map, and a
  team's type is recorded but does not change the planning POD.
- One mission per project at a time. A wrong find can be withdrawn (More, Withdraw the find), which
  reopens the search with the map as it was.
- Ending a real mission keeps its issues but removes the map, so write the after-action report first.

## Privacy and security

- **MCP clients.** If a site admin turns the MCP tools on and a person connects an AI client, what the tools
  return (sector chances, detections, issue keys) goes to that client under that person's own permissions.
  Do not connect a client to a project that holds a real search unless the team accepts that. See
  [PRIVACY.md](docs/PRIVACY.md).
- No Jira data leaves Atlassian, except what an MCP client returns to the person who connected it (see the MCP bullet above). The one outside address the manifest declares
  (`permissions.external.fetch.client`, marked `inScopeEUD: false`) is the public Terrain Tiles bucket on
  AWS Open Data: on a real mission the page downloads the few elevation images covering the map square to
  draw hillshade and contour lines. Nothing is sent with those requests, though the tile addresses show
  which few-kilometre area the map covers. Training missions fetch nothing. The other outside URLs are the
  issue panel icon on developer.atlassian.com (Atlassian) and the **Source code (AGPL-3.0)** link, which
  opens github.com in a new tab only when clicked.
- **Analyse a photo** reads the chosen photo inside the browser. The model and its runtime are files in
  the app's own Forge bundle; the photo is not sent anywhere. Only when the person adds hits does the
  page send the file name, the photo's size in pixels, one position, the scores and the pixel boxes to
  the app's import, which writes them into detection issues. onnxruntime-web needs the manifest's
  `permissions.content.scripts: 'unsafe-eval'` to start its WebAssembly runtime in the page.
- Data stays in the Jira site: issues, comments, issue properties and Forge storage. Plain-words
  comments are sent to Forge LLMs, which the Forge platform runs.
- Every page, panel and agent action checks the signed-in user's own Jira permissions
  before it reads or writes. A call with no user to check (for example from a rule run as
  the app) is refused and reads nothing.
- Only comment text is sent to Forge LLMs, not names or account IDs. See [docs/PRIVACY.md](docs/PRIVACY.md).
- The list of people who could be sent is given only to someone who may create and edit issues in the
  project. Ending a real mission, and withdrawing a find, are for the person who started it.
- Sightline checks project permissions, not Jira issue security levels. The mission page reads its own
  store, so a report or detection hidden from someone by a security level still shows on the page for
  anyone who can browse the project. Do not rely on security levels to hide parts of a mission.

## Built during Codegeist 2026

Everything in this repository was written during the submission period (it opened Oct 27; this repo's
first commit is Dec 18, 2026), with AI
coding assistance (Claude Code) directed and reviewed by the author; every commit dates from this build. It builds on
the separate [Sightline](https://github.com/Drivera0/sightline) project (tag `codegeist-start`) for three
things: the training data, the basemap images, and the person detector weights (release `model-onnx-v2`,
quantised to int8 for **Analyse a photo**). No code was copied. See [PROVENANCE.md](PROVENANCE.md) for
exactly what was reused and under which licence. HERIDAL photos: CC BY 3.0. Basemap data:
© OpenStreetMap contributors, ODbL. Detector weights: AGPL-3.0.

## Licence

AGPL-3.0-or-later; see [LICENSE](LICENSE) and [NOTICE](NOTICE). The detector model in
`ui/public/models/` is derived from AGPL-3.0 weights (YOLO11s trained with Ultralytics), so the app is
licensed the same way, and the page links to its source from the credits line under the map.
Source: github.com/Drivera0/sightline-forge. Third-party data keeps its own licence: HERIDAL CC BY 3.0,
OpenStreetMap data ODbL, basemap style by Protomaps.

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
