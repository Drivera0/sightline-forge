# Sightline: one page for judges

Five minutes, any Jira project (newer Jira sites call a project a "space"). Rovo is needed only for step 5; every step also has a button.
The first load can take up to about 30 seconds while Forge starts the app.
The numbers below are what a fresh training mission shows if you follow the steps in order; they are
checked by `test/demo-replay.test.js`. No real person is missing in the training mission.

| # | Do this | You should see |
|---|---|---|
| 1 | Open any project > **Sightline mission** tab (under **More** if the window is narrow; in a project made after installing, click **+** at the end of the tabs > **Apps** > **Sightline mission** > **Add to navigation**) > **Start the training mission** | 36 drone detections arrive as Jira issues in 6 waves within about a minute, on a 16-sector map |
| 2 | **Start reviewing** > on D-22 press **Person** (or P), then **Assign a team to C3** | "Your call matches", score 1/1; C3 goes first because a confirmed sighting is checked first, and a team is sent there |
| 3 | Assign a team to B3, click B3 on the map, click **70%** (how thoroughly the team searched) | Nobody was found, so B3 drops from 10% to 3.2%, every other sector rises, and the pick moves to C2 |
| 4 | Click B3's chance under the map | Where the number came from, step by step, each step with the Jira issue behind it |
| 5 | Only on a site with Rovo; elsewhere this button is not shown, so click **Assign a team to C2** instead. **Ask the Coordinator: what needs doing now?** Then "Assign a team to C2" and approve the card | Nothing is written before you approve; then a "Search sector C2" issue. The button creates the same issue. |
| 6 | Optional, in another project (if it is new, add the tab as in step 1): **Try a sample real mission**, then under the map **Starting map by: walking time** (shows a few seconds after the terrain loads) and back to **distance**, then **More > Starting chances** (rate one segment 9, **Use the average**), then **More > Analyse a photo > Try it on a sample aerial photo** | The map is 12 named sample segments in the shape CalTopo exports (made up, not a real plan); with walking time the chances move off ground that is slow to reach on foot (Upper Creek Bench 6.9% to 3.4%, Old Logging Road 4.2% to 6.5%) and **distance** puts them back; the rated segment rises to the top (Old Logging Road rated 9: 13%, the others 7%); a real detector runs in your browser (about 20 s) and each box you pick becomes a detection to review. The sample person was last seen 24 minutes before the start: a dotted line on the map marks the furthest they could have walked over the terrain since, and moves out each minute (a limit on walking; it changes no chance). |
| 7 | **Mark person found** on the radio call from C3 (it arrives about 20 seconds after step 2 and waits), or **Mark person found** in the header and choose D-22 > **Recall 2 teams** (1 if you skipped step 5) > **Write after-action report** | A report issue with the outcome, sectors, decisions with who and when, and the method's limits |
| 8 | Optional, for the MCP bonus. A site admin turns the tools on (Atlassian Administration > Apps > Sites > the site > Connected apps > Sightline). Then: `claude mcp add --transport http sightline https://mcp.atlassian.com/forge/d7ee1c40-3475-4d56-b5b4-24a73b1bd969`, `/mcp` to sign in, and ask "Use Sightline: what's the situation in project KAN?" (your project's key; naming Sightline matters if you have other connectors) | Sightline's 13 read-only tools answer from the live mission (for the sample mission on cleantest: 8 detections, Trailhead Basin 24.1%, nothing searched yet). Nothing is written. |

To undo everything: **More > Reset mission** deletes the issues the app created for it.

What Sightline never does: say an area is empty. It reports how thoroughly each area was searched,
because a search at 70% misses a person who is there 30% of the time.

Checked by tests, not only by hand: 556 tests, including three worked examples from the U.S. Coast
Guard's "The Theory of Search" (1996) that the map arithmetic reproduces. What has and has not been
checked live is listed in [docs/AGENT_EVAL.md](docs/AGENT_EVAL.md). Full details: [README.md](README.md).
