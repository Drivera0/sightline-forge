# Sightline for Jira: Privacy Policy

Last updated: December 18, 2026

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
- **In Forge storage.** Mission settings and the search probability map are stored in the app's Forge storage,
  which is hosted by Atlassian on its Forge platform.
- The app does not copy Atlassian account IDs, names or email addresses to any system outside Atlassian.

## Optional live detection

If you use live detection, a photo you attach to a mission issue is sent over HTTPS to the Sightline detection
service, hosted on Amazon Web Services in the us-west-2 region. The service runs a person-detection model on the
photo and returns the detections, which the app adds to your Jira project. Only the photo is sent: no Jira user
data goes with it. Photos are used only to run detection for your mission. They are not sold, shared, or used to
train models.

Training missions use sample photos bundled with the app and send nothing outside Atlassian.

## Removing data

- The app's **Reset mission** button deletes the issues and data the app created for a training mission.
- Uninstalling the app removes its Forge storage, as described in Atlassian's Forge documentation.
- Data stored as ordinary Jira issues and comments stays in your site until you delete it.
- To ask for deletion of photos held by the detection service, use the contact below.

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
