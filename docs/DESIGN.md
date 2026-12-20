# Interface design: direction and decisions

This records how the mission console is meant to look and why, so later changes follow the same rules
instead of adding another layer of overrides to `ui/src/styles.css`.

## Brief

A search coordinator runs a missing-person search from this page inside Jira, often for hours and under
pressure. The page has to read like an operations console: dense, quiet, and predictable, with the map
and the next decision always easy to find. It follows Jira's light and dark themes through the Atlassian
`--ds-*` tokens, loads nothing from another host, and uses plain CSS and React.

## References reviewed (Refero)

| Reference | What it was read for |
| --- | --- |
| shadcn (style system) | Neutral shell, hairline borders, medium-weight hierarchy, colour kept for function |
| Linear (issue list, issue detail) | Dense rows, right-aligned metadata, grey group bands, no cards inside cards |
| Attio (companies table), GitHub (roadmap table) | Table density, quiet column headers, status as a dot and a word |
| Fingerprint (overview) | One strip of figures, label over value, divided by hairlines |
| Chargetrip (route planner) | Map with a side panel, map controls and legend treatment |
| Cake (audit log) | Log rows and the toast |
| Slite, Supercut, Fibery, Kickstarter (confirm dialogs) | Title, body, right-aligned action bar, red for destructive actions |

## Direction

A border-led console in Jira's own tokens: the density of Linear and Attio on the neutral shell of
shadcn. The references supply structure, density and component treatment. None of their brand colours
or fonts are used.

Kept from the primary direction:

- Hairline borders separate things. Only layers that float (menus, popovers, dialogs, toasts) have a shadow.
- Lists are rows divided by hairlines, flush to the card edge. No bordered cards inside cards.
- Status is a small dot and a word. Colour carries meaning only (see the colour roles at the top of the stylesheet).
- One type family (the Jira body font), two weights in normal use, sizes from the `--fs-*` scale.

Borrowed, narrowly:

- From Fingerprint: the figures strip in the mission bar (label over value, cells divided by hairlines).
- From the confirm dialogs: the sticky action bar with Cancel then the action, destructive in red.

Rejected: coloured left stripes on panels, tinted card headers, uppercase labels, panel shadows,
reference brand colours, web fonts.

## Decision ledger

| Decision | Source | Rule | Why |
| --- | --- | --- | --- |
| Mission bar is one unit: title and actions, briefing line, figures strip, stage row | Fingerprint, Linear | Rows of one bordered block, divided by hairlines | The header used to be five separate boxes; one block reads as "the state of the mission" |
| Figures strip: label over value, equal cells | Fingerprint | Cells divided by hairlines, each opens its explanation | Clock, teams, effort and items to check are the numbers read most often |
| Stage row: six steps, the current one lit by a top rule | Linear tabs | Current step uses the primary colour once | Shows where the mission is without a second progress widget |
| Wide layout: field on the left (teams, tasks, sectors), map and timeline in the centre, decisions on the right (needs now, review, analyse, next, plan) | Chargetrip, Linear detail | Columns 280 / flexible / 320, widening at 1320 and 1600 px | Task rows were squeezed in the right column and the columns ended at very different heights |
| Cards: 1 px border, 40 px header bar with a hairline, no shadow | shadcn | Header buttons are 28 px | Calm, repeatable panel chrome |
| Teams, tasks, needs and sectors are flush rows | Linear, Attio | Row padding 8 to 12 px by 16 px, hairline between rows | Removes the card-inside-card look |
| Status chips are a dot and a word; counts are plain pills | Attio, GitHub | Dot colour follows the colour roles | Less colour noise, same information |
| Filter chips: pressed is a soft primary fill | Linear | One pressed treatment everywhere | The old inverted black chip was the loudest thing in the card |
| Segmented controls: sunken track, raised selected segment | shadcn | Same control for tabs and toggles | One control for one job |
| "Where to search next" figures are one strip of three cells | Fingerprint | Same treatment as the mission bar figures | The three numbers behind the recommendation read as a set |
| Items that need a person: a faint amber row, not a filled block | User constraint (dark theme) | Amber at 45% over the card | The full fill was heavy in dark mode |
| Menus, popovers, toasts: overlay surface, hairline, pop shadow | shadcn | The only shadows in the app | Floating layers need to separate from the page |
| Dialogs: title bar, content, sticky right-aligned action bar | Slite, Fibery, Kickstarter | Cancel then the action; destructive action in red | Standard confirmation pattern |
| Start screen options and the pre-flight box: bordered boxes, the suggested option outlined in the primary colour | Rejects list | No left stripes | Stripes were the last of the old treatment |
| Review card lays itself out from its own width (a container query), with the three answers as one list and a footer bar for the queue | Linear detail, Cake audit log | Picture, facts, question, footer; no rule per column | It was styled twice, once per column, and the empty photo frame took a third of the card |
| Map key and its switches are one bar along the bottom of the map card; the selected sector is a row under it | Chargetrip | Sunken bar, hairline above; switches are small segmented buttons | The key was loose text under the map and the selected sector was a box inside the card |
| Timeline: a filter bar, then log rows edge to edge with the time in mono | Cake audit log | Hairline between rows, hover on the row | Reads as a log, not a paragraph |
| Popovers use the same overlay surface as the menu; the map help button is a square header button | shadcn | One floating treatment | Three slightly different floating boxes |
| Quick start and the folded insights row are 40 px bars like a card header | Linear | Same height and padding as headers | They were a different height from everything round them |
| Plan lists are rows with hairlines, not grey pills | Linear, Attio | Same row rule as the other lists | Last of the boxes inside boxes |
| Each selector is defined once | Maintenance | Change the rule in place | The stylesheet had rules defined two and three times and unused rules; these were merged or removed |

## Rules the tests hold

`test/ui-foundation.test.js` and `test/ui-colour.test.js` enforce the type scale, weights, radii, the
spacing steps, and which selectors may use each role colour. They were not changed by this redesign.


## Third pass: the workspace (Dec 19)

A fresh start. The earlier passes kept one long page of cards; a tabbed dock beside the map was tried and dropped the same
day because it still read as the old page. This pass changes how the app is used: it is a sidebar app with one view per job.

References (Refero): Linear (sidebar with views and counts, issue rows with a status mark, the inbox with a list and a detail
beside it, a properties panel), Lemni inbox (list, thread, details), Marathon and Doppler activity feeds (a mark, a line,
the time on the right, grouped by day), Chargetrip route planner (map with one panel beside it, small tags on the map).

Direction: Linear leads for structure, density and surfaces. Chargetrip contributes the map view. Nothing else is borrowed.

| Decision | Source | Rule kept | Why |
|---|---|---|---|
| Sidebar with six views: Map, Inbox, Teams, Sectors, Activity, Insights; one shows at a time | Linear sidebar | Counts sit on the view's name; the current view is a filled row | The page was a wall of panels; each job now has its own screen |
| Mission name, status figures and progress live in the sidebar | Linear workspace sidebar, properties panel | Label left, value right; progress is a vertical line of stages | They stay in sight on every view without a header band |
| Inbox: what needs a person on the left, the review beside it | Linear inbox, Lemni inbox | One row per item: a status mark, a title, a muted line, one action | Replaces the "Needs you now" card and its orange boxes |
| Where to search next is a ranked table | Linear issue rows | Columns: sector, chance here, searched, team finds; the first row is the pick | Three boxed figures and a hidden "next best" list became one table that shows all of them |
| Activity is a feed | Marathon, Doppler | A mark on a line, the text, who, and the time on the right, grouped by day | Replaces the timestamp column and avatar list |
| Flat sections split by hairlines, no boxed cards in the views | Linear | 44 px section headers, 13 px semibold titles, rows 40 px | Boxes inside boxes were the main thing that looked generated |
| Neutral greys, ink for the primary action, 8 and 6 px corners | Linear | Orange stays "needs a person", green success, red danger | Colour is left for signals |
| Map labels are small tags: name and figure on one line | Chargetrip map tags | 4 px corners, regular weight for the figure | The large pills covered the map |
| A picked sector's figures and actions head the panel beside the map | Linear properties panel | Click on the map, read and act on the right | They sat under the map, below the fold |
| Quick start sits at the foot of the sidebar; only alerts appear above a view | Linear sidebar | A view starts directly under its title bar | Three strips stacked above every view pushed the work down |
| Sectors view is the full table; Insights is always open in the workspace | own constraint | One table per view | The short grouped list and the folded panel were leftovers of the long page |
| Anything that sends the user to a panel opens its view first | own constraint | Nothing is scrolled to, or answered by key, while hidden | Quick start, progress and the status figures all jump to panels |

Rejected: the dock of tabs, the charcoal header plate, warm paper surfaces, mono labels (all tried earlier the same day),
orange as the primary action, floating panels over the map (the Forge frame grows with its content, so nothing stays pinned).

Tests: `test/ui-colour.test.js` holds "the primary button is ink (paper in the dark theme)" in place of ADS blue. Changed on purpose.
The app no longer takes its surface and text colours from Jira's theme tokens; it still switches with Jira's light and dark mode.
The guided view keeps boxed panels beside the map, inside the same sidebar shell.
