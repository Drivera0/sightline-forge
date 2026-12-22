# Sightline for Jira: Privacy Policy

Last updated: December 21, 2026

Sightline for Jira ("the app") is a Forge app for Jira that helps a search team triage detections from aerial
photos and plan which areas to search next. It is built and maintained by an independent developer (GitHub:
[Drivera0](https://github.com/Drivera0)). This policy explains what data the app uses and where it goes.

## What the app reads

- Jira issues, comments and attachments in the projects where you use the app.
- The Atlassian account ID and display name of the person using the app, so a decision can be recorded with who
  made it.

## What the app stores, and where

- **Inside your Jira site.** Detections, sector assignments and the decision log (who confirmed, dismissed or
  marked an area searched, and when) are stored as Jira issues, issue properties and comments in your project.
- **In Forge storage.** Mission settings, field reports, and the record of each decision and search result
  (with the Atlassian account ID of the person who made it) are stored in the app's Forge storage, which is
  hosted by Atlassian on its Forge platform. The probability map is worked out from these records each time
  it is shown; it is not stored.
- The app does not copy Atlassian account IDs, names or email addresses to any system outside Atlassian.

## What leaves Atlassian: public terrain tiles only

The app has no external backend. Apart from what an MCP client returns to the person who connected it (see "Outside AI clients (MCP)" below), no Jira data, account IDs, names, notes, photos or tracks are sent to
any service outside Atlassian. Training missions use a map and sample photos bundled with the app.

On a real mission, the page draws the terrain (hillshade and contour lines) under the search map. To do that
your browser downloads the few public elevation images that cover the map square from Terrain Tiles on AWS
Open Data (`elevation-tiles-prod.s3.amazonaws.com`, run by Amazon Web Services). These are plain requests
for public files: nothing is sent with them, but the addresses of the files requested show which area of a
few kilometres the map covers, and Amazon receives your browser's IP address as with any web request. The
manifest declares this one address. If it cannot be reached, the map shows a plain grid instead.

On a real mission, **Analyse a photo** runs a person detector on a photo the user chooses, inside their
browser. The model and its runtime come from the app's own Forge bundle, and the photo is not uploaded
anywhere. Only when the user adds hits does the page send the file name, the photo's size in pixels, one
position, the detector scores and the pixel boxes to the app, which writes them into detection issues in
the Jira project. No pixels, crops or other photo metadata are sent.

## Field comments read by Forge LLMs

When a field team writes a comment in plain words on a Sightline assignment issue, the app may send that
comment's text to Forge LLMs, Atlassian's hosted language-model service on the Forge platform, to propose what
to record. The comment text is sent as written, so it may contain names or other details a person typed. No
other Jira fields, account IDs or user profiles are sent. Nothing is recorded until a person with
permission replies "confirm". Commands such as "POD 70" are read by the app itself and are not sent.

## Outside AI clients (MCP)

The app offers 13 read-only tools to MCP clients through Atlassian's Rovo MCP (Preview). They are off until a
site admin turns them on for the site. When a person connects a client such as Claude Code and signs in,
each call runs with that person's own permissions and returns what the matching Sightline action returns:
sector chances, detections, assignments and issue keys. That data goes to the client the person chose; the app
does not send it anywhere else, and the client's own policy applies to it. The tools change nothing in Jira.
The app receives only the tool call (the tool name and its inputs, such as a project key), not the person's
conversation or files. Admins can turn the tools off again, and a person can disconnect the client at any time.

## Removing data

- The app's **Reset mission** button deletes the issues and data the app created for a training mission.
- Uninstalling the app removes its Forge storage, as described in Atlassian's Forge documentation.
- Data stored as ordinary Jira issues and comments stays in your site until you delete it.

## What the app does not do

- No advertising, tracking or analytics.
- No selling or sharing of data with third parties.

## Limits

The app supports a search team's decisions. It does not declare any area free of missing persons, and it does not
replace the judgment of the people running the search.

## Changes and contact

Changes to this policy are published at this same address, with a new "Last updated" date. For questions or
deletion requests, leave a comment on this page or contact the developer through
[GitHub](https://github.com/Drivera0).
