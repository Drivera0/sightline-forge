# Demo video script: a starting draft

About **4½ minutes**. The limit is 5, and the video must be public on YouTube. Change the words so they sound like you;
keep the numbers, because they are what the app shows if you follow the steps in order.

**The one idea to get across:** a search that finds nobody still tells you where to look next.

## The script

| Time | On screen | Say |
|---|---|---|
| **1. The hook** 0:00–0:20 | The search map. Click **70%** on B3 and let the colours move. (Reuse the recording from part 5.) | "A team just searched this area and found nobody. That isn't a wasted trip. It tells us where to look next. This is Sightline, and it runs a missing-person search inside Jira." |
| **2. The problem** 0:20–0:40 | The Sightline start page in a Jira project | "When someone gets lost, a volunteer search manager has to decide where to send the next team. The clues are spread across drone photos, radio calls and paper forms. Sightline puts them in one place and keeps the map up to date." |
| **3. Start** 0:40–0:58 | Click **Start the training mission**. Speed up the drone sweep. | "This is a training mission, so nobody is really missing. A drone sweep comes back with thirty-six possible people. Each one becomes a Jira issue." |
| **4. Check a photo** 0:58–1:20 | **Start reviewing**, D-22, press **Person**. Show "Your call matches". Click **Assign a team to C3**. | "A person makes every call, not the AI. This one looks like someone, so I'll mark it. Sector C3 goes to the top of the list, and I send a team." |
| **5. Nobody found** 1:20–2:00 | Assign a team to **B3**. Click B3, then **70%**. Pause while the map changes. Then click B3's chance to open **Where this number came from**. | "A second team searches B3. They find nobody, and say their search was about seventy percent thorough. B3 drops from ten percent to three point two. Everywhere else goes up, and the next pick is C2. Sightline never says an area is empty, only how well it was searched. And I can click any number to see which Jira issues moved it." |
| **6. The agent** 2:00–2:50 | In Rovo, ask the **Search Coordinator**: "Plan the next shift for 3 teams". Show the plan: C2, B2, A3. Then type "Assign a team to C2". **Hold on the approval card**, then approve. Show the new issue. Then open **Who can go** (in **Where to search next**) for about 5 seconds. | "Now I ask our Rovo agent to plan the next shift for three teams. It picks C2, B2 and A3, using the numbers from the map. I ask it to send a team to C2, and it stops and asks me first. Nothing changes in Jira until I approve. There's the assignment. The list of people who can go comes from your Atlassian teams in the Teamwork Graph, and it never says anyone is free. Every agent action also has a button, so the app works without Rovo." |
| **7. A real mission** 2:50–3:20 | In a second project: the sample real mission with terrain. Then **More > Analyse a photo > Try it on a sample aerial photo**. Speed up the wait. | "For a real mission, you can bring in your own search areas and use real terrain. You can also check a drone photo. The detector runs in the browser, so the photo is never uploaded, and a person still checks every box." |
| **8. Found** 3:20–3:45 | Back in training: the radio call from C3. Click **Mark person found**, **Recall 2 teams**, **Write after-action report**. Scroll through the report. | "The team in C3 calls in. They've found the person. I recall the other teams, and one click writes the report: what was searched, who decided, and when." |
| **9. Other AI tools** 3:45–4:15 | A terminal with Claude Code. Show `claude mcp add --transport http sightline <address>` (already done before you record), then ask: "Use Sightline: what's the situation in project KAN?" Show the answer: 8 detections, Trailhead Basin at 24.1%, nothing searched yet. Crop or skip the browser sign-in page. | "Sightline also runs as an MCP server, so other AI tools can read the live mission. Only the thirteen read-only tools are offered. Nothing that writes to Jira is, so a person still approves every change. A site admin has to turn these tools on first." |
| **10. Close** 4:15–4:35 | The "Person found in sector C3" banner, or the final map | "Sightline is built on Atlassian Forge, with a Rovo agent, the Teamwork Graph and a read-only MCP server. It hasn't been used on a real search yet. We built it first for the people who train search teams. Because a search that finds nobody still tells you something." |

## Good extras, if you have time

Stay under 5 minutes. Each one takes about 15 seconds.

- **A report from a phone.** Comment `POD 70` on the "Search sector C2" issue in the Jira app. Say: "Teams can report from the field with a comment." C2 is then finished, so part 8 will say **Recall 1 team**.
- **The simulation.** Open **Insights > Does re-ranking help?** Say: "In a simulation of this mission, updating the map reaches a fifty percent chance of a find after eleven teams, instead of thirteen."

## Before you record

- **MCP part (9).** Do this the day before, not on camera:
  1. A site admin turns the 13 tools on at Atlassian Administration > Apps > Sites > the site > Connected apps > Sightline. Do it on the site you will use. It has been done on **cleantest**, whose project **KAN** has a sample mission.
  2. Run `claude mcp add --transport http sightline https://mcp.atlassian.com/forge/d7ee1c40-3475-4d56-b5b4-24a73b1bd969`, then `/mcp` and sign in. Check that `claude mcp list` shows `sightline` as Connected.
  3. Ask the question once off camera. A new session may be needed before the tools show up.
  4. Use training data only. Keep your email, Atlassian account and any token off screen, including the sign-in page.
- Use a Jira site with Rovo and a project with no Sightline mission running. If one is running, **More > Reset mission** deletes the issues it made, so check that nobody needs them.
- Do parts 3 to 6 and then 8 in one go, in that order. Record part 7 separately, in another project.
- Review **only D-22**. Other answers can change the numbers.
- Wait until all 36 photos have arrived before you start reviewing. D-22 should be on top, at 82%.
- The radio call shows up about 20 seconds after you send the team to C3. It waits for you, so leave it until part 8.
- Do one full practice run first. Rovo words its answers a little differently each time.
- Record at 1920 × 1080 with the browser zoomed in so text is readable. Hide bookmarks, other tabs, email addresses and notifications.

## Rules to keep

- Never say or show an area as "clear" or "cleared". If the agent uses the word, record that part again.
- Say it is a training mission, and keep a small "Training: nobody is missing" label on screen.
- Don't claim the detector is accurate, or that a real team has used the app.
- Credit the photos on screen or in the YouTube description: "Photos: HERIDAL (Božić-Štulić, Marušić and Gotovac, 2019), CC BY 3.0. Map data © OpenStreetMap contributors."
- No music unless you have the rights to it, and no other companies' logos.
- When you speed up a wait, show a small "4x" label.

## If you need a 60-second version

Use parts 1, 5, 6 and 8, then the last sentence of part 10.
