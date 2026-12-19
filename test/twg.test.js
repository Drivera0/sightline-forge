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

  // The member query asks for no account type field (unverified in the schema; an unknown field would
  // fail the whole query). Account types come from one bulk Jira lookup instead; an account Jira does
  // not return is kept on the name filter.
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
  assert.deepEqual(r.people.map((p) => p.accountId).sort(), ["u-ann", "u-app"], "an app named like a person, unknown to Jira's lookup, is not caught by the name filter");
  site.users = { "u-ann": { displayName: "Ann Talbot" }, "u-app": { displayName: "Jira Automation", accountType: "app" } };
  r = await availableSearchers(site.projectKey, ME);
  assert.deepEqual(r.people.map((p) => p.accountId), ["u-ann"], "the bulk lookup says u-app is an app, so it is dropped");
  site.users = {};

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

test("graph members are checked with one bulk Jira lookup: an app account with a person-like name is dropped", async () => {
  const site = fresh();
  site.graph = twoTeams;
  // Cy is an app account whose name does not look like a bot; Ana is a person; Jira does not return Ben.
  site.users = { "acc-a": { displayName: "Ana", accountType: "atlassian" }, "acc-c": { displayName: "Cy", accountType: "app" } };
  const r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.source, "teamwork-graph");
  assert.deepEqual(r.people.map((p) => p.accountId).sort(), ["acc-a", "acc-b"], "the app account is dropped; an account Jira did not return is kept");
  const bulk = site.calls.filter((c) => c.startsWith("GET /rest/api/3/user/bulk?"));
  assert.equal(bulk.length, 1, "one bulk call");
  const asked = new URL(bulk[0].slice(4), "https://x").searchParams.getAll("accountId").sort();
  assert.deepEqual(asked, ["acc-a", "acc-b", "acc-c"]);
});

test("if the bulk account lookup fails, the graph list keeps the name filter only", async () => {
  const site = fresh();
  site.graph = twoTeams;
  site.failBulk = true;
  site.users = { "acc-c": { displayName: "Cy", accountType: "app" } };
  const r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.source, "teamwork-graph");
  assert.deepEqual(r.people.map((p) => p.accountId).sort(), ["acc-a", "acc-b", "acc-c"]);
});

test("a graph list that is all app accounts falls back to Jira's assignable users", async () => {
  const site = fresh();
  site.graph = twoTeams;
  site.users = { "acc-a": { accountType: "app" }, "acc-b": { accountType: "app" }, "acc-c": { accountType: "customer" } };
  site.assignableUsers = [{ accountId: "acc-z", displayName: "Zoe", active: true, accountType: "atlassian" }];
  const r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.source, "jira-fallback");
  assert.deepEqual(r.people.map((p) => p.accountId), ["acc-z"]);
});

// ---------- people who cannot be assigned issues in the project ----------

test("graph members Jira cannot assign in the project are left out, with a note naming them", async () => {
  const site = fresh();
  site.graph = twoTeams;
  // The one list call returns only Ana; Ben and Cy are checked one by one and Cy is not assignable.
  site.assignableUsers = [{ accountId: "acc-a", displayName: "Ana", active: true, accountType: "atlassian" }];
  site.notAssignable = ["acc-c"];
  const r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.source, "teamwork-graph");
  assert.deepEqual(r.people.map((p) => p.accountId).sort(), ["acc-a", "acc-b"]);
  assert.ok(r.notes.some((x) => /not assignable in this project/.test(x) && /Cy/.test(x)));
  const lists = site.calls.filter((c) => c.startsWith("GET /rest/api/3/user/assignable/search?") && !c.includes("accountId="));
  const singles = site.calls.filter((c) => c.startsWith("GET /rest/api/3/user/assignable/search?") && c.includes("accountId="));
  assert.equal(lists.length, 1, "one list call");
  assert.equal(singles.length, 2, "only the people missing from the list are checked on their own");
  assert.ok(!JSON.stringify(r).match(/\bfree\b/i));
});

test("if the assignability check fails, the graph list is kept unchanged", async () => {
  const site = fresh();
  site.graph = twoTeams;
  site.failAssignable = true;
  const r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.source, "teamwork-graph");
  assert.deepEqual(r.people.map((p) => p.accountId).sort(), ["acc-a", "acc-b", "acc-c"]);
  assert.ok(!r.notes.some((x) => /not assignable/.test(x)));
});

test("individual assignability checks are capped", async () => {
  const site = fresh();
  const members = Array.from({ length: 14 }, (_, i) => ({ __typename: "AtlassianUser", accountId: `m-${i}`, name: `M${String(i).padStart(2, "0")}` }));
  site.graph = (q, v, op) => (op === "sightline_userTeams" ? page("atlassianUserInTeams", [{ __typename: "AtlassianTeam", id: "ari:t", displayName: "T" }]) : page("atlassianTeamMembers", members));
  site.notAssignable = members.map((m) => m.accountId);
  const r = await availableSearchers(site.projectKey, ME);
  const singles = site.calls.filter((c) => c.startsWith("GET /rest/api/3/user/assignable/search?") && c.includes("accountId="));
  assert.equal(singles.length, 10);
  assert.equal(r.source, "teamwork-graph");
  assert.equal(r.people.length, 4, "the 4 people past the cap are not checked and stay on the list");
});

test("a graph list where nobody can be assigned falls back to Jira's assignable users", async () => {
  const site = fresh();
  site.graph = twoTeams;
  site.notAssignable = ["acc-a", "acc-b", "acc-c"];
  site.assignableUsers = [{ accountId: "acc-z", displayName: "Zoe", active: true, accountType: "atlassian" }];
  const r = await availableSearchers(site.projectKey, ME);
  assert.equal(r.source, "jira-fallback");
  assert.deepEqual(r.people.map((p) => p.accountId), ["acc-z"]);
});
