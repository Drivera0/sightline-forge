/**
 * "Who can go" (src/backend/twg.js, src/rovo-twg.js): people from the Teamwork Graph sorted by their
 * open Sightline assignments, and the Jira fallback when the graph errors or answers 200 with nothing.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { install } from "./helpers/fake-forge.js";
import { availableSearchers } from "../src/backend/twg.js";
import { getAvailableSearchers } from "../src/rovo-twg.js";

console.error = () => {};
console.warn = () => {};

const ME = "acc-me";
let n = 0;
const fresh = () => install(`W${String.fromCharCode(65 + (n++ % 26))}`);

/** An open Sightline assignment in the fake site, assigned to `accountId`. */
const openAssignment = (site, accountId, status = "indeterminate") =>
  site.issues.set(`${site.projectKey}-${site.nextIssue++}`, {
    summary: "Search sector A1",
    labels: ["sightline", "sightline-assignment"],
    properties: {},
    status,
    assignee: accountId,
    comments: [],
  });

const page = (field, nodes, pageInfo = { hasNextPage: false, endCursor: null }) => ({
  body: { data: { [field]: { edges: nodes.map((node) => ({ node })), pageInfo } } },
});

/** A graph with two teams; the members of team-1 come in two pages, the first one short. */
function twoTeams(query, variables, op) {
  if (op === "sightline_userTeams") {
    assert.equal(variables.userId, `ari:cloud:identity::user/${ME}`);
    return page("atlassianUserInTeams", [
      { __typename: "AtlassianTeam", id: "ari:team-1", displayName: "Ground team" },
      { __typename: "AtlassianTeam", id: "ari:team-2", displayName: "Dog team" },
    ]);
  }
  if (op === "sightline_teamMembers" && variables.teamAri === "ari:team-1" && !variables.after) {
    return page("atlassianTeamMembers", [{ __typename: "AtlassianUser", id: "ari:cloud:identity::user/acc-a", accountId: "acc-a", name: "Ana" }], { hasNextPage: true, endCursor: "c1" });
  }
  if (op === "sightline_teamMembers" && variables.teamAri === "ari:team-1" && variables.after === "c1") {
    return page("atlassianTeamMembers", [{ __typename: "AtlassianUser", id: "ari:cloud:identity::user/acc-b", name: "Ben" }]);
  }
  if (op === "sightline_teamMembers" && variables.teamAri === "ari:team-2") {
    return page("atlassianTeamMembers", [
      { __typename: "AtlassianUser", id: "ari:cloud:identity::user/acc-a", accountId: "acc-a", name: "Ana" },
      { __typename: "AtlassianUser", id: "ari:cloud:identity::user/acc-c", accountId: "acc-c", name: "Cy" },
    ]);
  }
  throw new Error(`unexpected graph call ${op} ${JSON.stringify(variables)}`);
}

test("Teamwork Graph teams and members give people sorted by open assignments", async () => {
  const site = fresh();
  site.graph = twoTeams;
  openAssignment(site, "acc-a");
  openAssignment(site, "acc-a");
  openAssignment(site, "acc-c");
  openAssignment(site, "acc-b", "done"); // finished: does not count

  const r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.source, "teamwork-graph");
  assert.deepEqual(
    r.people.map((p) => [p.accountId, p.openAssignments]),
    [["acc-b", 0], ["acc-c", 1], ["acc-a", 2]],
  );
  assert.equal(r.people[1].name, "Cy");
  assert.equal(r.people[0].accountId, "acc-b", "the account id is read from the user ARI when accountId is missing");
  assert.deepEqual(r.people[2].teams.sort(), ["Dog team", "Ground team"]);
  // The second page of team-1 was read because hasNextPage was true, even though the first page was short.
  assert.ok(site.graphCalls.some(([op, v]) => op === "sightline_teamMembers" && v.after === "c1"));
  assert.ok(!r.notes.some((x) => /not available/.test(x)));
  assert.ok(!JSON.stringify(r).match(/\bclear(ed)?\b/i));
});

test("a 200 answer with no teams falls back to Jira's assignable users, with a note", async () => {
  const site = fresh();
  site.graph = () => page("atlassianUserInTeams", []);
  site.assignableUsers = [
    { accountId: "acc-x", displayName: "Xu", active: true, accountType: "atlassian" },
    { accountId: "acc-y", displayName: "Yan", active: true, accountType: "atlassian" },
    { accountId: "bot-1", displayName: "Automation", active: true, accountType: "app" },
    { accountId: "acc-old", displayName: "Gone", active: false, accountType: "atlassian" },
  ];
  openAssignment(site, "acc-x");

  const r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.source, "jira-fallback");
  assert.deepEqual(r.people.map((p) => [p.accountId, p.openAssignments]), [["acc-y", 0], ["acc-x", 1]]);
  assert.ok(r.notes.some((x) => /Teamwork Graph was not available/.test(x) && /no teams/.test(x)));
});

test("a 200 answer that carries errors is not taken as success", async () => {
  const site = fresh();
  site.graph = () => ({ body: { errors: [{ message: "operation name of the shape ...", extensions: { classification: "DataFetchingException" } }] } });
  site.assignableUsers = [{ accountId: "acc-x", displayName: "Xu", active: true, accountType: "atlassian" }];
  const r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.source, "jira-fallback");
  assert.ok(r.notes.some((x) => /DataFetchingException/.test(x)));
});

test("a graph call that throws (scope missing, platform refusal) falls back to Jira", async () => {
  const site = fresh();
  site.graph = () => {
    throw new Error("Insufficient scopes: read:graph:team:atlassian");
  };
  site.assignableUsers = [{ accountId: "acc-x", displayName: "Xu", active: true, accountType: "atlassian" }];
  const r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.source, "jira-fallback");
  assert.deepEqual(r.people.map((p) => p.accountId), ["acc-x"]);
  assert.ok(r.notes.some((x) => /Insufficient scopes/.test(x)));
});

test("teams with no readable members fall back to Jira", async () => {
  const site = fresh();
  site.graph = (q, v, op) => (op === "sightline_userTeams" ? page("atlassianUserInTeams", [{ __typename: "AtlassianTeam", id: "ari:t", displayName: "T" }]) : page("atlassianTeamMembers", []));
  site.assignableUsers = [{ accountId: "acc-x", displayName: "Xu", active: true, accountType: "atlassian" }];
  const r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.source, "jira-fallback");
  assert.ok(r.notes.some((x) => /no members/.test(x)));
});

test("the list is capped at 25 people", async () => {
  const site = fresh();
  site.graph = () => page("atlassianUserInTeams", []);
  site.assignableUsers = Array.from({ length: 40 }, (_, i) => ({ accountId: `acc-${i}`, displayName: `P${String(i).padStart(2, "0")}`, active: true, accountType: "atlassian" }));
  const r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.people.length, 25);
  assert.ok(r.notes.some((x) => /25 people/.test(x)));
});


test("the Rovo action says where the list came from", async () => {
  const site = fresh();
  site.graph = twoTeams;
  const r = await getAvailableSearchers({ projectKey: site.projectKey }, { principal: { accountId: ME } });
  assert.equal(r.error, undefined);
  assert.equal(r.source, "teamwork-graph");
  assert.match(r.cameFrom, /Teamwork Graph/);
});

test("the Rovo action refuses a project the user cannot browse and reads nothing", async () => {
  const site = fresh();
  site.graph = twoTeams;
  site.permissions.BROWSE_PROJECTS = false;
  const r = await getAvailableSearchers({ projectKey: site.projectKey }, { principal: { accountId: ME } });
  assert.match(r.error, /do not have access/);
  assert.equal(site.graphCalls.length, 0);
  assert.equal(site.calls.length, 0);
});

// ---------- bots and apps are not searchers ----------

test("isBotAccount: app and customer accounts, and names ending in a separate 'bot', are bots; Talbot is not", async () => {
  const { isBotAccount } = await import("../src/backend/twg.js");
  for (const u of [{ accountType: "app", name: "Jira Automation" }, { accountType: "customer", name: "Pat" }, { name: "config-fy26-bot" }, { name: "deploy_bot" }, { name: "Release (Automation bot)" }, { name: "Slack Bot" }, { name: "bot" }]) {
    assert.equal(isBotAccount(u), true, JSON.stringify(u));
  }
  for (const u of [{ name: "Ann Talbot" }, { name: "Abbott Lee" }, { name: "Botha Smith" }, { name: "Robot Wars Fan" }, { accountType: "atlassian", name: "Dana" }, {}]) {
    assert.equal(isBotAccount(u), false, JSON.stringify(u));
  }
});

test("Who can go leaves out bot accounts from the Teamwork Graph and from the Jira fallback", async () => {
  const site = fresh();
  site.graph = (q, v, op) =>
    op === "sightline_userTeams"
      ? page("atlassianUserInTeams", [{ __typename: "AtlassianTeam", id: "ari:t", displayName: "Ground team" }])
      : page("atlassianTeamMembers", [
          { __typename: "AtlassianUser", accountId: "u-ann", name: "Ann Talbot" },
          { __typename: "AtlassianUser", accountId: "u-bot", name: "config-fy26-bot" },
        ]);
  let r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.source, "teamwork-graph");
  assert.deepEqual(r.people.map((p) => p.accountId), ["u-ann"]);

  // Graph results are filtered by name only: the member query asks for no account type field
  // (unverified in the schema; an unknown field would fail the whole query), so none is used.
  let membersQuery = "";
  site.graph = (q, v, op) => {
    if (op === "sightline_userTeams") return page("atlassianUserInTeams", [{ __typename: "AtlassianTeam", id: "ari:t", displayName: "Ground team" }]);
    membersQuery = q;
    return page("atlassianTeamMembers", [
      { __typename: "AtlassianUser", accountId: "u-ann", name: "Ann Talbot" },
      { __typename: "AtlassianUser", accountId: "u-app", name: "Jira Automation", accountType: "app" },
    ]);
  };
  r = await availableSearchers(site.projectKey, ME);
  assert.doesNotMatch(membersQuery, /accountType/);
  assert.deepEqual(r.people.map((p) => p.accountId).sort(), ["u-ann", "u-app"], "an app named like a person is not caught by the name filter");

  site.graph = null;
  site.assignableUsers = [
    { accountId: "u-dana", displayName: "Dana", active: true, accountType: "atlassian" },
    { accountId: "u-cfg", displayName: "config-fy26-bot", active: true, accountType: "atlassian" },
    { accountId: "u-app", displayName: "Jira Automation", active: true, accountType: "app" },
  ];
  r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.source, "jira-fallback");
  assert.deepEqual(r.people.map((p) => p.accountId), ["u-dana"]);
});
