/**
 * In-memory stand-ins for Forge storage and the Jira REST API, so the mission logic can be tested
 * without a Jira site. `install()` swaps them in on the real @forge modules and returns the fake
 * site: its issues, comments, links, and switches to make parts of Jira fail or refuse.
 */
import api from "@forge/api";
import { kvs } from "@forge/kvs";
import { setChat } from "../../src/backend/llm-fieldreport.js";
import { useTransport } from "../../src/backend/live.js";

/** Every live update the backend sent, newest last: { channel, payload, claims }. Tests may empty it. */
export const liveUpdates = [];
export const fakeRealtime = {
  signRealtimeToken: async (channel, claims, permissions) => ({ token: JSON.stringify({ channel, claims, permissions }), expiresAt: Math.floor(Date.now() / 1000) + 900 }),
  publishGlobal: async (channel, payload, { token } = {}) => {
    const t = JSON.parse(token);
    if (t.channel !== channel || !t.permissions.includes("publish")) return { eventId: null, eventTimestamp: null, errors: [{ message: "bad token" }] };
    liveUpdates.push({ channel, payload, claims: t.claims });
    return { eventId: String(liveUpdates.length), eventTimestamp: String(Date.now()) };
  },
};
useTransport(fakeRealtime);

const respond = (status, body) => {
  const text = body === undefined ? "" : JSON.stringify(body);
  return { status, ok: status >= 200 && status < 300, text: async () => text, json: async () => JSON.parse(text) };
};

export function install(projectKey = "SAR") {
  const store = new Map();
  const site = {
    projectKey,
    store,
    issues: new Map(), // key -> { labels, properties, summary, description, status, assignee, comments: [] }
    links: [], // [inwardKey, outwardKey, typeName]
    calls: [], // "METHOD path" of every Jira call made as the app
    userCalls: [], // every permission check made as the user
    commentsBy: [], // [issueKey, "user" | "app"] for every comment posted, in order
    userCommentStatus: null, // a status (e.g. 403) that Jira answers to a comment posted as the user
    permissions: { BROWSE_PROJECTS: true, CREATE_ISSUES: true, EDIT_ISSUES: true, TRANSITION_ISSUES: true, ASSIGN_ISSUES: true, DELETE_ISSUES: true },
    linkTypes: [{ name: "Blocks" }, { name: "Relates" }],
    transitions: [
      { id: "11", to: { statusCategory: { key: "indeterminate" } } },
      { id: "31", to: { statusCategory: { key: "done" } } },
    ],
    // what /project/{key}/statuses answers: one entry per issue type, with the statuses its workflow uses
    projectStatuses: [
      {
        id: "10001",
        name: "Task",
        subtask: false,
        statuses: [
          { id: "1", name: "To Do", statusCategory: { key: "new" } },
          { id: "3", name: "In Progress", statusCategory: { key: "indeterminate" } },
          { id: "10002", name: "Done", statusCategory: { key: "done" } },
        ],
      },
    ],
    failWorkflow: false, // true: transitions, assignee and links all answer with an error
    consentNeeded: false, // true: asUser throws Forge's "user has not allowed the app" error
    nextIssue: 1,
    // Teamwork Graph: (query, variables, operationName) => { status, body } for requestTeamworkGraph as
    // the user, or throws. null: the call throws, as when the platform refuses it.
    graph: null,
    graphCalls: [], // [operationName, variables] of every Teamwork Graph call
    users: {}, // what /user?accountId= answers, by account id: { displayName, accountType, active }; others 404
    assignableUsers: [], // what /user/assignable/search answers: [{ accountId, displayName, active, accountType }]
    text: (key) => JSON.stringify(site.issues.get(key)),
    // Forge LLMs: (prompt) => response for chat(), or null to fail as when the usage quota is used up.
    llm: null,
    llmCalls: [], // every prompt sent to chat()
  };

  // ---- Forge LLMs ----
  setChat(async (prompt) => {
    site.llmCalls.push(prompt);
    if (!site.llm) {
      const e = new Error("Usage quota exceeded");
      e.code = "FORGE_LLMS_USAGE_QUOTA_EXCEEDED";
      e.status = 429;
      throw e;
    }
    return site.llm(prompt);
  });

  // ---- storage ----
  kvs.get = async (key) => (store.has(key) ? structuredClone(store.get(key)) : undefined);
  // keyPolicy FAIL_IF_EXISTS: the check and the write happen in one step, as in Forge storage.
  kvs.set = async (key, value, options) => {
    if (options?.keyPolicy === "FAIL_IF_EXISTS" && store.has(key)) {
      throw Object.assign(new Error(`Key ${key} already exists`), { code: "KEY_ALREADY_EXISTS" });
    }
    store.set(key, structuredClone(value));
  };
  kvs.delete = async (key) => void store.delete(key);
  kvs.query = () => {
    let prefix = "";
    const q = {
      where: (_field, cond) => {
        prefix = cond.values[0];
        return q;
      },
      limit: () => q,
      cursor: () => q,
      getMany: async () => ({ results: [...store].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })) }),
    };
    return q;
  };

  // ---- Jira as the app ----
  const requestJira = async (route, options = {}, as = "app") => {
    const path = route.value ?? String(route);
    const method = options.method ?? "GET";
    const body = typeof options.body === "string" ? JSON.parse(options.body) : null;
    if (as === "app") site.calls.push(`${method} ${path}`);
    let m;
    if (path === "/rest/api/3/serverInfo") return respond(200, { baseUrl: "https://example.atlassian.net" });
    if (path.includes("/createmeta/")) return respond(200, { issueTypes: [{ id: "10001", name: "Task", subtask: false }] });
    if (method === "POST" && path === "/rest/api/3/issue") {
      const key = `${projectKey}-${site.nextIssue++}`;
      site.issues.set(key, {
        summary: body.fields.summary,
        description: body.fields.description,
        labels: [...(body.fields.labels ?? [])],
        properties: Object.fromEntries((body.properties ?? []).map((p) => [p.key, p.value])),
        status: "new",
        assignee: null,
        comments: [],
      });
      return respond(201, { key });
    }
    if (path === "/rest/api/3/issueLinkType") return site.failWorkflow ? respond(404, { errorMessages: ["Issue linking is disabled"] }) : respond(200, { issueLinkTypes: site.linkTypes });
    if (method === "POST" && path === "/rest/api/3/issueLink") {
      if (site.failWorkflow) return respond(400, { errorMessages: ["no"] });
      site.links.push([body.inwardIssue.key, body.outwardIssue.key, body.type.name]);
      return respond(201);
    }
    if (path.startsWith("/rest/api/3/user?")) {
      const id = new URL(path, "https://x").searchParams.get("accountId");
      const u = site.users[id];
      return u ? respond(200, { accountId: id, accountType: "atlassian", active: true, ...u }) : respond(404, { errorMessages: [`Specified user does not exist or you do not have required permissions`] });
    }
    if (path.startsWith("/rest/api/3/user/assignable/search?")) {
      // With accountId: that one person if assignable (everyone is, unless listed in site.notAssignable).
      // site.failAssignable makes every call fail.
      if (site.failAssignable) return respond(500, { errorMessages: ["assignable lookup failed"] });
      const one = new URL(path, "https://x").searchParams.get("accountId");
      if (one) return respond(200, (site.notAssignable ?? []).includes(one) ? [] : [{ accountId: one, active: true, accountType: "atlassian" }]);
      return respond(200, site.assignableUsers);
    }
    if (path.startsWith("/rest/api/3/user/bulk?")) {
      // Only the accounts site.users knows come back, like Jira; site.failBulk makes the lookup fail.
      if (site.failBulk) return respond(500, { errorMessages: ["bulk lookup failed"] });
      const ids = new URL(path, "https://x").searchParams.getAll("accountId");
      const values = ids.filter((id) => site.users[id]).map((id) => ({ accountId: id, accountType: "atlassian", active: true, ...site.users[id] }));
      return respond(200, { values, total: values.length, isLast: true });
    }
    // Users with every listed permission in the project: the asked-for account if the fake site grants
    // all of them (site.userPermissions[accountId] overrides site.permissions for one user).
    if (path.startsWith("/rest/api/3/user/permission/search?")) {
      const q = new URL(path, "https://x").searchParams;
      const id = q.get("accountId");
      const perms = site.userPermissions?.[id] ?? site.permissions;
      const all = q.get("permissions").split(",").every((p) => perms[p]);
      return respond(200, all && id ? [{ accountId: id }] : []);
    }
    // A search that asks for assignees (open-assignment counts): label filter as below, plus each
    // issue's assignee and status, and "statusCategory != Done" applied.
    if (path === "/rest/api/3/search/jql" && body?.fields?.includes?.("assignee")) {
      const label = /labels = "([^"]+)"/.exec(body.jql)?.[1];
      const notDone = /statusCategory != Done/.test(body.jql);
      return respond(200, {
        issues: [...site.issues]
          .filter(([, i]) => (!label || i.labels.includes(label)) && (!notDone || i.status !== "done"))
          .map(([key, i]) => ({ key, fields: { assignee: i.assignee ? { accountId: i.assignee } : null, status: { statusCategory: { key: i.status } } } })),
      });
    }
    if (path === "/rest/api/3/search/jql") {
      const label = /labels = "([^"]+)"/.exec(body.jql)?.[1];
      return respond(200, { issues: [...site.issues].filter(([, i]) => !label || i.labels.includes(label)).map(([key]) => ({ key })) });
    }
    if ((m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)(.*)$/.exec(path))) {
      const [, key, rest] = m;
      const issue = site.issues.get(key);
      if (!issue) return respond(404, { errorMessages: ["Issue does not exist"] });
      if (rest.startsWith("/properties/")) {
        const value = issue.properties[rest.slice("/properties/".length)];
        return value === undefined ? respond(404, { errorMessages: ["no property"] }) : respond(200, { value });
      }
      if (rest === "/attachments") return respond(200, []);
      if (rest === "/comment") {
        issue.comments.push(JSON.stringify(body.body));
        site.commentsBy.push([key, as]);
        return respond(201, {});
      }
      if (rest === "/assignee") {
        if (site.failWorkflow) return respond(400, { errors: { assignee: "User cannot be assigned issues." } });
        issue.assignee = body.accountId;
        return respond(204);
      }
      if (rest === "/transitions" && method === "GET") return site.failWorkflow ? respond(500, { errorMessages: ["boom"] }) : respond(200, { transitions: site.transitions });
      if (rest === "/transitions" && method === "POST") {
        issue.status = site.transitions.find((t) => t.id === body.transition.id).to.statusCategory.key;
        return respond(204);
      }
      if (rest === "?fields=status") return respond(200, { fields: { status: { statusCategory: { key: issue.status } } } });
      if (method === "PUT" && rest === "") {
        for (const op of body.update?.labels ?? []) {
          if (op.add && !issue.labels.includes(op.add)) issue.labels.push(op.add);
          if (op.remove) issue.labels = issue.labels.filter((l) => l !== op.remove);
        }
        return respond(204);
      }
      if (method === "DELETE") {
        site.issues.delete(key);
        return respond(204);
      }
    }
    if (path === `/rest/api/3/project/${projectKey}/statuses`) return respond(200, site.projectStatuses);
    throw new Error(`fake Jira has no route for ${method} ${path}`);
  };
  api.asApp = () => ({ requestJira: (route, options) => requestJira(route, options, "app") });

  // ---- Jira as the user: the permission check, and posting comments ----
  api.asUser = () => ({
    requestTeamworkGraph: async (query, variables, operationName) => {
      site.graphCalls.push([operationName, variables]);
      if (site.consentNeeded) {
        const e = new Error("Authentication Required");
        e.name = "NEEDS_AUTHENTICATION_ERR";
        throw e;
      }
      if (!site.graph) throw new Error("fake Teamwork Graph: not available");
      const { status = 200, body } = await site.graph(query, variables, operationName);
      return respond(status, body);
    },
    requestJira: async (route, options = {}) => {
      const path = route.value ?? String(route);
      if (site.consentNeeded) {
        if (!path.endsWith("/comment")) site.userCalls.push(path);
        const e = new Error("Authentication Required");
        e.name = "NEEDS_AUTHENTICATION_ERR";
        throw e;
      }
      if ((options.method ?? "GET") === "POST" && /^\/rest\/api\/3\/issue\/[A-Z]+-\d+\/comment$/.test(path)) {
        if (site.userCommentStatus) return respond(site.userCommentStatus, { errorMessages: ["You do not have permission to comment"] });
        return requestJira(route, options, "user");
      }
      site.userCalls.push(path);
      const asked = new URL(path, "https://x").searchParams.get("permissions").split(",");
      return respond(200, { permissions: Object.fromEntries(asked.map((p) => [p, { havePermission: !!site.permissions[p] }])) });
    },
  });
  return site;
}
