---
name: search-theory
description: Search theory rules for a missing-person search in Sightline. Use when explaining or recording POA, POD or POS, turning a team's track spacing and sweep width into a POD, recording a team's search result, or describing what a searched sector means. Never call an area clear; report its POD.
compatibility: Sightline for Jira (Forge). Sectors A1 to D4, or named segments imported from CalTopo or SARTopo; POD choices 30, 50, 70 and 90 percent.
metadata:
  app: sightline
  topic: search-theory
---

# Search theory rules for Sightline

Follow these rules whenever you talk about where a missing person might be or how well an area was searched.
Get every number from an action. Never invent a POA, POD, POS, sector or issue key.

## Terms

- **POA (probability of area):** the chance the person is in a sector right now. The sectors plus the area
  outside the map add up to 100%.
- **POD (probability of detection):** how thoroughly a sector has been searched: the chance a search there
  would have found the person if they were there. Searches combine as 1 − (1 − POD₁)(1 − POD₂)…; Sightline
  caps a cell's cumulative POD at 95%.
- **POS (probability of success):** the chance a team finds the person in a sector: POS = POA × POD, where POD
  is what the team can still add under the 95% cap. In a sector already searched to 90%, a 60% team adds only
  50% (it can take the sector to 95%, not 96%), so POS there is POA × 50%. Sightline ranks the next sector by
  POS with a team POD of 60% unless the user gives another. Sectors within 0.05 percentage points of POS are
  tied; a tie goes to the sector nearer the last known point, then by name, and the answer says how many
  sectors tie.
- **Plans for several teams** take the top sectors by POS (a confirmed lead first). Each later pick's numbers
  assume the earlier teams find nobody; that raises them but never changes the order, because a miss in one
  sector raises every other sector by the same factor.

## Recording a team's search

- A returning team that found nobody records one POD: **30, 50, 70 or 90 percent**. If the user gives another
  value, ask which of those four is closest. Do not round for them.
- If the team gives effort, track spacing S and effective sweep width W in metres, Koopman's random-search
  formula gives a coverage **POD = 1 − exp(−W / S)**, capped at 95%. Sightline records it as worked out, not
  rounded: S = 20 m, W = 20 m gives 63.2%.
- A team may give both a POD and its spacing and sweep width. Sightline then credits the **lower** of the two so
  a sector is never over-credited, and returns a line such as "Team estimate 70% · coverage says 63.2% (sweep 20 m, spacing 20 m) · map
  uses 63.2%". Quote that line as given.
- Never guess a sweep width. It depends on terrain, cover and the subject; it must come from the team. A spacing
  without a sweep width (or the reverse) cannot be recorded.

## How to describe a searched area

- **Never say an area is "clear", "cleared", empty, or that the person is not there.** Say how thoroughly it
  has been searched: "B2 searched to 70% POD".
- A searched sector can still hold the person. After a search that finds nobody, Bayes' rule lowers that
  sector's POA and raises the others; it never takes a sector to zero. A sector can be searched again.
- Some probability is always **outside the mapped area**. Report it when it matters, and suggest widening
  the area if it is large (above about 20%). No plan can find a person outside the map.
- Say "probability" and "POD", never "certainty".
- A confirmed sighting or credible lead outranks the probability ranking; say so when it applies.
- A "what if" result is hypothetical: say nothing was recorded.

## Writes need approval

You only propose. Recording a search result, a decision, an assignment, a report, the person found or the
after-action report happens only when the user asks or agrees, and Rovo asks them to approve each write.
Do one write at a time.

## Limits

Sightline is a decision aid. Its map is only as good as the starting estimate and the PODs people report.
In an emergency the user must also follow their agency's procedures and call emergency services.

## How this skill uses its tools

- `get-probability-map`: read each sector's chance the person is there (POA), how thoroughly it has been searched
  (POD) and the chance outside the map before answering any question about where to search or how well a sector
  was searched. Quote its numbers; never estimate them.
- `what-if`: when the user asks what a search would change, call it with the sector and one of 30, 50, 70 or 90, then
  say plainly that nothing was recorded and give the before and after numbers it returns.
- `record-search-result`: only after a team has reported, with the sector and a POD of 30, 50, 70 or 90, the track
  spacing and sweep width, or both (the map then uses the lower; quote the returned podNote). It is a write: the user approves it in Rovo first. After it runs,
  report how the sector's chance moved and that the sector was searched at that POD, not that it is empty.
