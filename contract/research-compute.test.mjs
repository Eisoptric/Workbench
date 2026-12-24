// Machines the assistant rents on GPUtw: against a fake GPUtw API, the person's key stays in the app, renting waits for
// the person in every mode, and the assistant can only touch the machines it rented for the project.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { bench, until } from "./files-support.mjs";

const KEY = "gputw_live_contract_key_0123456789";
let gputw;
let workbench;

/** A GPUtw API that answers the calls the app makes and keeps each request. */
function fakeGputw() {
  /** While set, replies to `create` wait until this many are there, and go out together. */
  const together = { count: 0, waiting: [] };
  const requests = [];
  const machines = new Map();
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const url = new URL(request.url, "http://x");
      requests.push({ method: request.method, path: url.pathname, query: url.search, auth: request.headers.authorization ?? null, agent: request.headers["user-agent"] ?? null, body: body ? JSON.parse(body) : null });
      const send = (status, data, error = null) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ success: status < 400, data, error }));
      };
      const keyed = request.headers.authorization === `Bearer ${KEY}`;
      if (request.method === "GET" && url.pathname === "/gpus/active") return send(200, [{ id: "cat-3090", name: "RTX 3090 24GB", vramGb: 24, architecture: "Ampere", liveRentablePrice: 0.375, availableGpus: 3, offers: [{ gpuCount: 1, hourlyRate: 0.375 }] }]);
      if (request.method === "GET" && url.pathname === "/templates") return send(200, [{ id: "tpl-torch", name: "PyTorch", dockerImage: "gputw/pytorch:latest", category: "ml", architectures: ["amd64"] }]);
      if (!keyed) return send(401, null, "Invalid API key");
      if (request.method === "GET" && url.pathname === "/nodes/available") return send(200, [{ id: "node-1", hourlyRate: 0.375, gpuCount: 1 }]);
      if (request.method === "POST" && url.pathname === "/instances/create") {
        const id = `inst-${machines.size + 1}`;
        machines.set(id, "RUNNING");
        together.waiting.push(() => send(201, { id, name: JSON.parse(body).name ?? "GPU 1", status: "DEPLOYING", hourlyRate: 0.375, gpuCount: 1, template: "gputw/pytorch:latest" }));
        if (together.waiting.length >= together.count) for (const reply of together.waiting.splice(0)) reply();
        return;
      }
      const status = /^\/instances\/([\w-]+)\/status$/.exec(url.pathname);
      if (request.method === "GET" && status) return machines.has(status[1]) ? send(200, { status: machines.get(status[1]), ready: true }) : send(404, null, "Instance not found");
      if (request.method === "POST" && ["/instances/stop", "/instances/delete"].includes(url.pathname)) {
        const id = JSON.parse(body).instanceId;
        if (!machines.has(id)) return send(404, null, "Instance not found");
        machines.set(id, url.pathname.endsWith("stop") ? "STOPPED" : "TERMINATED");
        return send(200, { id, status: machines.get(id) });
      }
      send(404, null, "Not found");
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    together,
    stop: () => new Promise((done) => server.close(done)),
  })));
}

before(async () => {
  gputw = await fakeGputw();
  // The gateway is a port on this computer where nothing listens, so connecting fails at once and never leaves it.
  workbench = await bench({ env: { WORKBENCH_GPUTW_API_BASE: gputw.url, WORKBENCH_GPUTW_SSH_GATEWAY: "127.0.0.1:9" } });
});
after(async () => {
  await workbench?.stop();
  await gputw?.stop();
});

/** A project chat whose agent has the research tools, in the default Agent (bypass) mode. */
async function bed() {
  const folder = await workbench.folder();
  const setup = await workbench.chat(folder, { mcpConnectionIds: ["research"] });
  return { ...setup, route: `/projects/${setup.project.id}/research` };
}

/** One tool call, its action, and the whole run. */
async function act(setup, name, args) {
  const run = await setup.turn([[name, args]]);
  return { action: run.actions.at(-1), run };
}

/** A rental the person answers: `allow` or not. */
async function rent(setup, args, allow) {
  const started = await setup.start([["research_compute", { action: "create", ...args }]]);
  const waiting = await until("the approval", () => workbench.api("GET", `/runs/${started.id}`), (run) => run.status === "waiting_approval");
  assert.match(waiting.actions.at(-1).reason, /billed by the hour/);
  await workbench.api("POST", `/runs/${started.id}/actions/${waiting.actions.at(-1).id}/decision`, { allow });
  return workbench.finished(started.id);
}

test("the catalog needs no key; anything else asks the person to add one in Environment, never in chat", async () => {
  const setup = await bed();
  const offers = await act(setup, "research_compute", { action: "offers" });
  assert.equal(offers.action.status, "completed", offers.action.reason);
  assert.equal(offers.action.result.gpus[0].catalogId, "cat-3090");
  assert.equal(offers.action.result.gpus[0].hourlyPrice, 0.375);
  const nodes = await act(setup, "research_compute", { action: "offers", catalogId: "cat-3090" });
  assert.equal(nodes.action.status, "failed");
  assert.match(nodes.action.reason, /No GPUtw key yet.*Environment.*never ask for the key in chat/);
  assert.equal((await workbench.api("GET", "/compute/gputw")).configured, false);
});

test("the key is checked, kept, sent only to GPUtw and never handed back", async () => {
  const refused = await workbench.call("PUT", "/compute/gputw", { key: "sk-not-gputw" });
  assert.equal(refused.status, 400);
  const saved = await workbench.api("PUT", "/compute/gputw", { key: KEY });
  assert.deepEqual(saved, { provider: "gputw", configured: true });
  assert.doesNotMatch(JSON.stringify(await workbench.api("GET", "/compute/gputw")), /gputw_live_/);

  const setup = await bed();
  const nodes = await act(setup, "research_compute", { action: "offers", catalogId: "cat-3090" });
  assert.equal(nodes.action.status, "completed", nodes.action.reason);
  assert.equal(nodes.action.result.nodes[0].id, "node-1");
  const call = gputw.requests.findLast((request) => request.path === "/nodes/available");
  assert.equal(call.auth, `Bearer ${KEY}`);
  assert.match(call.agent, /^Eisoptric-Workbench\//);
  assert.equal(call.query, "?catalogId=cat-3090");
  // The public catalog goes without it.
  assert.equal(gputw.requests.find((request) => request.path === "/gpus/active").auth, null);
  assert.doesNotMatch(JSON.stringify(nodes.run), /gputw_live_/);
});

test("renting waits for the person even in Agent mode, and a refusal rents nothing", async () => {
  await workbench.api("PUT", "/compute/gputw", { key: KEY });
  const setup = await bed();
  const before = gputw.requests.filter((request) => request.path === "/instances/create").length;
  const denied = await rent(setup, { nodeId: "node-1", templateId: "tpl-torch", autoStopHours: 2 }, false);
  assert.equal(denied.actions.at(-1).status, "denied");
  assert.equal(gputw.requests.filter((request) => request.path === "/instances/create").length, before);
  assert.deepEqual((await workbench.api("GET", `${setup.route}/compute`)).machines, []);
});

test("every rental has an auto-stop timer of a day at most, and names one image", async () => {
  await workbench.api("PUT", "/compute/gputw", { key: KEY });
  const setup = await bed();
  for (const [args, said] of [
    [{ nodeId: "node-1", templateId: "tpl-torch" }, /autoStopHours/],
    [{ nodeId: "node-1", templateId: "tpl-torch", autoStopHours: 48 }, /from 0.25 to 24/],
    [{ nodeId: "node-1", autoStopHours: 2 }, /templateId or template/],
    [{ nodeId: "../x", templateId: "tpl-torch", autoStopHours: 2 }, /nodeId/],
  ]) {
    const run = await rent(setup, args, true);
    assert.equal(run.actions.at(-1).status, "failed");
    assert.match(run.actions.at(-1).reason, said);
  }
});

test("a rented machine is followed, connected as the remote host, and stopped; others are not the assistant's", async () => {
  await workbench.api("PUT", "/compute/gputw", { key: KEY });
  const setup = await bed();
  const rented = await rent(setup, { nodeId: "node-1", templateId: "tpl-torch", autoStopHours: 3, name: "ioi" }, true);
  const created = rented.actions.at(-1);
  assert.equal(created.status, "completed", created.reason);
  const id = created.result.machine.instanceId;
  const sent = gputw.requests.findLast((request) => request.path === "/instances/create");
  assert.deepEqual(sent.body, { nodeId: "node-1", templateId: "tpl-torch", autoStopHours: 3, name: "ioi" });

  const status = await act(setup, "research_compute", { action: "status", instanceId: id });
  assert.equal(status.action.result.status.status, "RUNNING");
  const listed = await workbench.api("GET", `${setup.route}/compute`);
  assert.equal(listed.machines.length, 1);
  assert.equal(listed.machines[0].status, "RUNNING");
  assert.equal(listed.machines[0].hourlyRate, 0.375);

  // A machine the app did not rent for this project is the person's.
  const other = await act(setup, "research_compute", { action: "stop", instanceId: "inst-999" });
  assert.equal(other.action.status, "failed");
  assert.match(other.action.reason, /did not rent that machine/);
  assert.equal(gputw.requests.filter((request) => request.path === "/instances/stop").length, 0);

  // Connecting makes it the project's host through the gateway, marked as the app's; nothing answers there here.
  const connected = await act(setup, "research_compute", { action: "connect", instanceId: id, workdir: "/workspace/ioi" });
  assert.equal(connected.action.status, "completed", connected.action.reason);
  assert.equal(connected.action.result.worker.state, "unreachable");
  assert.equal(connected.action.result.ssh, `ssh -p 9 pod-${id}@127.0.0.1`);
  const target = (await workbench.api("GET", `${setup.route}/remote`)).target;
  assert.equal(target.host, `ssh://pod-${id}@127.0.0.1:9`);
  assert.equal(target.workdir, "/workspace/ioi");
  assert.deepEqual(target.provisioned, { provider: "gputw", instanceId: id });

  // The person stops it from Environment; then installing on it is no longer the assistant's.
  const stopped = await workbench.api("POST", `${setup.route}/compute/${id}/stop`);
  assert.equal(stopped.state, "stopped");
  assert.equal(gputw.requests.findLast((request) => request.path === "/instances/stop").body.instanceId, id);
  assert.equal((await workbench.api("GET", `${setup.route}/compute`)).machines[0].state, "stopped");
  const install = await act(setup, "research_remote", { action: "install" });
  assert.equal(install.action.status, "failed");
  assert.match(install.action.reason, /person's own host is theirs/);
});

test("machines rented and stopped at the same moment all stay in the project's list", async () => {
  await workbench.api("PUT", "/compute/gputw", { key: KEY });
  const setup = await bed();
  const count = 8;
  const waiting = [];
  for (let index = 0; index < count; index += 1) {
    const chat = await setup.newThread(`Rental ${index}`);
    const run = await setup.start([["research_compute", { action: "create", nodeId: "node-1", templateId: "tpl-torch", autoStopHours: 1 }]], "go", chat.id);
    waiting.push(await until("the approval", () => workbench.api("GET", `/runs/${run.id}`), (now) => now.status === "waiting_approval"));
  }
  gputw.together.count = count;
  try {
    await Promise.all(waiting.map((run) => workbench.api("POST", `/runs/${run.id}/actions/${run.actions.at(-1).id}/decision`, { allow: true })));
    await Promise.all(waiting.map((run) => workbench.finished(run.id)));
  } finally {
    gputw.together.count = 0;
  }
  const { machines } = await workbench.api("GET", `${setup.route}/compute`);
  assert.equal(new Set(machines.map((machine) => machine.instanceId)).size, count);
  await Promise.all(machines.map((machine) => workbench.api("POST", `${setup.route}/compute/${machine.instanceId}/stop`)));
  const after = (await workbench.api("GET", `${setup.route}/compute`)).machines;
  assert.deepEqual(after.map((machine) => machine.state), Array(count).fill("stopped"));
});

test("a host the person names is theirs: saving it drops the rented mark, and the assistant cannot install there", async () => {
  const setup = await bed();
  const target = await workbench.api("PUT", `${setup.route}/remote`, { host: "ssh://me@lab.example:2200", workdir: "/srv/project", program: "/opt/workbench-server", provisioned: { provider: "gputw", instanceId: "inst-1" } });
  assert.equal(target.target.host, "ssh://me@lab.example:2200");
  assert.equal(target.target.provisioned, undefined);
  for (const host of ["ssh://me@lab:99999", "ssh://-oProxyCommand=x", "me@lab -p 22", "ssh://me@lab:22/x"]) {
    const refused = await workbench.call("PUT", `${setup.route}/remote`, { host, workdir: "/srv/project", program: "/opt/workbench-server" });
    assert.equal(refused.status, 400, host);
  }
  const install = await act(setup, "research_remote", { action: "install" });
  assert.equal(install.action.status, "failed");
  assert.match(install.action.reason, /person's own host is theirs/);
});

test("the assistant has the skills for rented machines and for Colab", async () => {
  const setup = await bed();
  const names = (await act(setup, "research_skill", {})).action.result.skills.map((item) => item.name);
  for (const name of ["gputw-machines", "colab-notebooks"]) assert.ok(names.includes(name), name);
  assert.match((await act(setup, "research_skill", { name: "gputw-machines" })).action.result.instructions, /autoStopHours/);
  assert.match((await act(setup, "research_skill", { name: "colab-notebooks" })).action.result.instructions, /cannot rent or connect to Colab/);
});
