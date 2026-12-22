# Devpost write-up: a starting draft

This is a draft to borrow from, not final text. Rewrite it in your own words. Lines starting with **Your turn**
mark places where only you can say what happened. The facts match app version 7.90.0 (Dec 21, 2026).

Deadline: **Tuesday, Dec 22, 2026, 12:00 pm Pacific.** Aim to submit by 10:00 am. Nothing can be changed after the deadline.

## Four rules for whatever you write

1. **Never say an area is "clear" or "cleared".** Sightline says how well an area was searched, never that nobody is there.
2. **Don't say "Runs on Atlassian" or "no outside addresses".** The page downloads public terrain images for real missions.
3. **Don't suggest a real search team has used it.** There has been no field trial, and no search expert has reviewed it.
4. **Call the comparison numbers a simulation** every time you use them.

---

## Title

Sightline for Jira: search mission control

## Tagline (pick one)

- A search that finds nobody still tells you where to look next.
- Turn drone photos, team reports and unsuccessful searches into one live map of where to search next, inside Jira.
- Mission control for missing-person searches, in Jira.

## Inspiration

When someone is lost in the backcountry, a volunteer search manager has to decide where to send the next team. The
information is spread over drone photos, radio calls, paper forms and spreadsheets.

The hard part is the search that finds nobody. It feels like a wasted trip, but it is evidence: that area is now less
likely, and everywhere else is a little more likely. The math for this has existed since the 1940s, and it helped
find an airliner lost in the Atlantic ([Stone et al., 2014](https://arxiv.org/abs/1405.4720)). Keeping it up to date by
hand "can take hours" ([Wright and Smith, 2020](https://journalofsar.com/wp-content/uploads/2020/04/v4-9bTHE-SAR-PLANNING-P-181101-Smith-and-Wright.pdf.pdf)).

A search is also already shaped like Jira work. A photo needs a reviewer, an area needs a team, and every decision
needs a name and a time. So we built the map on top of Jira.

**Your turn:** Why did you care about this problem? Two honest sentences beat a paragraph of statistics. You can mention
that an earlier team project, a person detector for drone photos, placed 2nd at the OpenCV AI Competition 2026, and that
a box on a photo still doesn't tell anyone where to send a team.

## Who it is for

First, people who **train** search managers: courses, exercises and after-action reviews. They need one Jira site and don't
have to change how live searches run. Next, the planning teams of volunteer search groups.

- Canada has about 9,000 volunteer searchers in 300 teams ([Public Safety Canada](https://www.publicsafety.gc.ca/cnt/mrgnc-mngmnt/rspndng-mrgnc-vnts/nss/srv-brs-en.aspx)).
- In British Columbia, 3,200 volunteers in 78 teams respond to 1,960 incidents a year ([BCSARA](https://bcsara.com/2025/05/familiar-territory-false-security-95-of-bc-search-and-rescues-involve-locals/)).
- One drone flight can produce 1,000 to 50,000 images. In one search, 18,759 frames were cut to 1,377 for people to check by hand ([arXiv 2309.01904](https://arxiv.org/abs/2309.01904)).

## What it does

Sightline adds a mission page to a Jira project, a panel on each mission issue, and a Rovo agent called the Search Coordinator.

- **People check every photo.** Each possible person a detector finds becomes a Jira issue. Someone answers Person, Not a person or Unsure.
- **The map learns from searches that find nobody.** Record how thoroughly a team searched, and that area's chance drops, the others rise and the next suggestion updates.
- **Every number explains itself.** Click an area's chance to see each search and decision that moved it, with the Jira issue behind it.
- **The agent asks before it acts.** It can read the mission, plan a shift and suggest where teams go. In Rovo chat, nothing is written until a person approves it. Every agent action also has a button.
- **Teams report from the field.** A Jira comment such as `POD 70` records a result. Plain words work too: Sightline repeats what it understood and records it only after someone replies `confirm`.
- **It handles real missions.** Start from any point, bring in search areas from CalTopo or SARTopo, use real terrain and walking time, upload a team's GPS track, hand over to the next shift, or suspend and resume the search.
- **It finds people in your own photos.** Analyse a photo runs a person detector in the browser. The photo is never uploaded, and a person checks every box.
- **It ends with a record.** One click writes an after-action report listing what was searched, who decided what, and when.

POD means *probability of detection*: the chance a search would have found the person if they were there.

## Try it in five minutes

> Paste the install link here. Dan has it.

You need a Jira site where you can install apps. Rovo is optional. The first load can take about 30 seconds.

1. Open any project, choose **Sightline mission** (it may be under **More**) and click **Start the training mission**. 36 possible people arrive as Jira issues, on a map of 16 sectors.
2. Click **Start reviewing**. On D-22, press **Person**. It says "Your call matches". Click **Assign a team to C3**.
3. Assign a team to **B3**, click B3 on the map, then click **70%**. Nobody was found, so B3 drops from 10% to 3.2% and the next suggestion becomes C2.
4. Click **Ask the Coordinator: what needs doing now?**, type "Assign a team to C2" and approve the card. Without Rovo, click **Assign a team to C2**.
5. On the radio call from C3, click **Mark person found**. Then click **Recall 2 teams** and **Write after-action report**.

6. Optional, for other AI tools: a site admin turns the 13 read-only tools on (Atlassian Administration > Apps > Sites > your site > Connected apps > Sightline). Then connect an MCP client, for example `claude mcp add --transport http sightline https://mcp.atlassian.com/forge/d7ee1c40-3475-4d56-b5b4-24a73b1bd969`, and ask "Use Sightline: what's the situation in project KAN?" (use your own project's key). If you are not a site admin, the demo video shows this step.

To undo it all: **More > Reset mission**. No real person is missing in the training mission. The full guide is in [JUDGES.md](../../JUDGES.md).

## How we built it

- **Forge** runs the whole app; there is no server of our own. The mission page is React (Custom UI) and the issue panel is UI Kit.
- **A Rovo agent** with 22 actions: 13 only read and 9 write. It also has a reusable search-theory skill.
- **A read-only MCP server** (`rovo:mcp`, Preview) offers the 13 reading actions to tools such as Claude Code. The 9 writing actions are not on it, and a test fails if any tool on the server is not a read (`GET`) action. Each call runs with the signed-in person's own Jira permissions, and a site admin must turn the tools on. We tested it on the live app with Claude Code.
- **Teamwork Graph:** **Who can go** and the agent's `get-available-searchers` read the user's Atlassian teams from the Teamwork Graph, and fall back to Jira's assignable users. They say which source they used, and never say anyone is free or on shift.
- **Forge LLMs** read plain-words field reports.
- **Jira is the record.** Photos, assignments and reports are ordinary issues with labels and comments. No custom fields and no setup.
- **The search map** uses Bayes' rule. It is recalculated from the recorded decisions each time, so it can't drift from the record.
- **556 automated tests** run without a Jira site. They include three worked examples from the US Coast Guard's *The Theory of Search* and a replay of the five steps above.

The architecture picture is [docs/architecture.png](../architecture.png). It would work well in the gallery.

## Challenges we ran into

Pick two or three and tell the story of each.

- **Letting an AI agent write to Jira safely.** Each action checks the person's own Jira permissions, Rovo asks for approval, and the code still refuses writes that break the rules, such as sending a second team to an area that already has one.
- **Running a detector inside Jira.** The model is 10.4 MB and the photos should stay private, so it runs in the browser. The sample photo takes about 20 seconds.
- **People change Jira from outside the app.** Someone can drag an issue to Done or comment from a phone. Sightline notices and asks for the missing search result.
- **Offering an outside MCP server without weakening the approval rule.** Only the 13 read actions are exposed, a test enforces it, and each call still goes through the same project access check as the agent.
- **Never promising an area is empty.** However often an area is searched, its search credit stops at 95%, so its chance never reaches zero.

**Your turn:** What broke at the worst moment, and how did you fix it?

## Accomplishments we're proud of

- The whole loop works on a fresh install: photos, review, assignment, result, new map, find and report.
- Every number on the map can be traced to a Jira issue.
- In a **simulation**, updating the map after each search reached a 50% chance of a find after 5 teams. Ranking the areas once took 7, and searching in grid order took 11.

If you use that last point, keep the caveat: it assumes the person stayed close to where they were last seen. With a nearly flat starting map, all three took 15. On the training mission it was 11, 13 and 14.

## What we learned

Ideas to start from. Keep only what is true for you.

- An unsuccessful search is information, but only if someone writes down how thorough it was.
- An agent is easier to trust when it shows its numbers and asks first.
- Saying what an app can't know, such as "this area is empty", is a design decision.

**Your turn:** What would you do differently next time?

## What's next

- Have search and rescue volunteers review it, then try it in a training exercise.
- Test the photo detector on real search photos.
- Support more than one mission in a project.

## Limits (keep this section; honesty helps)

- No field trial, and no search expert has reviewed it. We know of no search team that runs searches in Jira today.
- The training mission uses real aerial test photos on a simulated flight path.
- The photo detector misses people and marks things that aren't people. We make no accuracy claim.
- How thorough a search was is usually a person's estimate.
- One mission per project at a time.
- The MCP server is a Preview feature and is off until a site admin turns it on. What its tools return goes to the AI client the person connected, so don't connect one to a real search.

## Built with

Atlassian Forge, Jira Cloud, Rovo agent, Rovo skill, Rovo MCP, Forge LLMs, Teamwork Graph, Forge storage, Forge Realtime,
Custom UI, UI Kit, React, Vite, JavaScript, Node.js, onnxruntime-web, YOLO11, HERIDAL, OpenStreetMap, Protomaps

---

## Answers for the other form fields

| Field | Suggested answer |
|---|---|
| Category | Apps for Specialized Industries. Sightline gives search managers the context for one expert decision: where to send the next team. |
| Bonus | **Best Agents** (the Search Coordinator `rovo:agent`, 22 `rovo:action` modules and a `rovo:skill`), **Best app with Atlassian MCP** (`rovo:mcp` module `sightline-mcp`, 13 read-only tools) and **Best apps with Teamwork Graph integration** (reads the user's teams for **Who can go**). Tick every bonus the form allows. If it allows only one, **Best Agents** fits best, because the agent is in the main demo. Give the judges the MCP address `https://mcp.atlassian.com/forge/d7ee1c40-3475-4d56-b5b4-24a73b1bd969` and say the tools must be turned on by a site admin. |
| App ID | `d7ee1c40-3475-4d56-b5b4-24a73b1bd969` |
| Project start date | Dec 18, 2026 (the first commit) |
| Built during the submission period | All the code in this repo. Reused from the earlier Sightline project: the training data, the basemap images and the detector model. Details are in [PROVENANCE.md](../../PROVENANCE.md). |
| AI tools used | Claude Code helped write the code, directed and reviewed by the author. In the app: Rovo, Forge LLMs and a YOLO11 detector. Add anything else you used, including for the write-up or video. |
| Forge feedback | **Your turn.** Two real examples: `forge lint` sometimes failed and then passed with no change, and the in-browser detector needed the `unsafe-eval` permission. |

**Credits to include:** HERIDAL photos by Božić-Štulić, Marušić and Gotovac (IJCV 2019), CC BY 3.0. Map data © OpenStreetMap contributors.

## Before you submit

- [ ] Install link pasted, and opened once to check it
- [ ] Video public on YouTube and under 5 minutes, and it shows the agent, the approval card and the MCP step ([VIDEO_SCRIPT.md](VIDEO_SCRIPT.md))
- [ ] MCP tools turned on by a site admin on the site you recorded on (and on any site the judges are told to use)
- [ ] Every bonus you want is ticked on the form, with the MCP address and a line saying an admin must turn the tools on
- [ ] 3 to 6 screenshots: the map before and after B3, a photo review, the agent's approval card, the report, the architecture picture
- [ ] Everyone on the team has accepted the Devpost invitation
- [ ] The GitHub repo is public if you link to it (it was private on Dec 21; the page's "Source code" link needs it too)
- [ ] All "Your turn" lines and this checklist removed from what you paste
- [ ] The links to files in this repo changed to full GitHub links, or removed
