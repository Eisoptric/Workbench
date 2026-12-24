// Finding papers and checking references, for the person's library and for the assistant. A stand-in on this computer plays
// arXiv, OpenAlex, Crossref and DataCite. docs/research-contract.md is the contract.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { bench } from "./files-support.mjs";

let workbench;
let services;
const asked = [];

/** One entry of arXiv's feed. */
const entry = (id, title, year, summary) => `<entry><id>http://arxiv.org/abs/${id}v2</id><published>${year}-01-02T00:00:00Z</published><title>${title}</title><summary>${summary}</summary><author><name>K. Wang</name></author></entry>`;
const FEED = {
  "2211.00593": entry("2211.00593", "Interpretability in the Wild", 2022, "We explain a circuit &amp; test it. ".repeat(200)),
  "2301.05217": entry("2301.05217", "Progress measures for grokking", 2023, "Short."),
  "1706.03762": entry("1706.03762", "Attention Is All You Need", 2017, "We propose an architecture. ".repeat(200)),
};
const PEOPLE = "<author><name>A. Person</name></author>".repeat(300);
const CROSSREF = { DOI: "10.1234/real", title: ["A Real Paper"], author: [{ given: "A", family: "Lin" }], published: { "date-parts": [[2020]] }, "container-title": ["Journal"] };

/** What the service named in the path's first part answers, or nothing, which is a 404. */
function reply(host, url) {
  if (host === "export.arxiv.org") {
    const ids = url.searchParams.get("id_list");
    const query = url.searchParams.get("search_query") ?? "";
    if (query.includes("busy")) return "Rate exceeded.";
    if (query.includes("many")) return `<feed>${Array.from({ length: 20 }, (_, at) => entry(`2401.${String(at).padStart(5, "0")}`, `Paper ${at}`, 2024, "Models of &lt;1B beat &gt;10B. ".repeat(60)).replace(/<author>.*<\/author>/, PEOPLE)).join("")}</feed>`;
    const found = ids !== null ? ids.split(",").map((id) => FEED[id]).filter(Boolean) : query.startsWith("ti:") ? Object.values(FEED).filter((item) => query.includes(/<title>(.*?)</.exec(item)[1])) : Object.values(FEED);
    return `<?xml version="1.0"?><feed>${found.join("")}</feed>`;
  }
  if (host === "api.crossref.org") {
    const doi = decodeURIComponent(url.pathname.split("/works/")[1] ?? "");
    if (doi) return doi === CROSSREF.DOI ? JSON.stringify({ message: CROSSREF }) : null;
    return JSON.stringify({ message: { items: [CROSSREF] } });
  }
  if (host === "api.datacite.org") {
    return url.pathname.endsWith("10.5281%2Fzenodo.1") ? JSON.stringify({ data: { attributes: { doi: "10.5281/zenodo.1", titles: [{ title: "A Data Set" }], creators: [{ name: "Li" }], publicationYear: 2024, publisher: "Zenodo" } } }) : null;
  }
  if (host === "doi.org") return url.pathname === "/api/handles/10.6245%2Fjlis" ? JSON.stringify({ responseCode: 1 }) : null;
  return host === "api.openalex.org" ? JSON.stringify({ results: [{ title: "Open", publication_year: 2024, abstract_inverted_index: { one: [0], two: [1] }, cited_by_count: 3 }] }) : null;
}

before(async () => {
  services = createServer((request, response) => {
    const [, host, ...rest] = request.url.split("/");
    const url = new URL(`http://service/${rest.join("/")}`);
    asked.push([host, url]);
    const body = reply(host, url);
    response.writeHead(body === null ? 404 : 200).end(body ?? "");
  });
  await new Promise((resolve) => services.listen(0, "127.0.0.1", resolve));
  workbench = await bench({ env: { WORKBENCH_LITERATURE_BASE: `http://127.0.0.1:${services.address().port}` } });
});
after(async () => { await workbench?.stop(); services?.close(); });

/** A project chat whose agent has the research tools, and one call of the paper tool with what came of it. */
async function bed() {
  const setup = await workbench.chat(await workbench.folder(), { mcpConnectionIds: ["research"] });
  const papers = async (args) => {
    const action = (await setup.turn([["research_papers", args]])).actions.at(-1);
    return action.status === "completed" ? action.result : { refused: action.reason };
  };
  return { ...setup, papers };
}

test("the assistant finds papers with their abstracts and links, in an answer its model is sent whole", async () => {
  const setup = await bed();
  // Looking for papers changes nothing, so a chat that only reads may do it too.
  await workbench.api("PATCH", `/threads/${setup.thread.id}`, { chatMode: "manual" });
  const found = await setup.papers({ action: "search", query: "indirect object \"activation patching\"" });
  assert.equal(found.source, "arxiv");
  assert.equal(asked.at(-1)[1].searchParams.get("search_query"), 'all:indirect AND all:object AND all:"activation patching"');
  assert.deepEqual(found.items.map((item) => [item.title, item.year, item.arxivId, item.url]), [
    ["Interpretability in the Wild", "2022", "2211.00593", "https://arxiv.org/abs/2211.00593"],
    ["Progress measures for grokking", "2023", "2301.05217", "https://arxiv.org/abs/2301.05217"],
    ["Attention Is All You Need", "2017", "1706.03762", "https://arxiv.org/abs/1706.03762"],
  ]);
  assert.match(found.items[0].abstract, /^We explain a circuit & test it\. .{3000,3700}…$/s);
  assert.equal(found.items[1].abstract, "Short.");
  assert.ok(JSON.stringify(found).length < 8_000);
  assert.deepEqual((await setup.papers({ action: "search", query: "x", since: 2023 })).items.map((item) => item.arxivId), ["2301.05217"]);
  assert.equal(asked.at(-1)[1].searchParams.get("search_query"), "(all:x) AND submittedDate:[202301010000 TO 999912312359]", "the service looks for the years itself");
  const many = await setup.papers({ action: "search", query: "many", limit: 20 });
  assert.equal(many.items.length, 20);
  assert.match(many.items[19].authors, /^A\. Person and A\. Person and A\. Person and 297 others$/);
  assert.match(many.items[19].abstract, /^Models of <1B beat >10B\. Models/);
  assert.ok(JSON.stringify(many).length < 8_000, `${JSON.stringify(many).length}`);
  assert.match((await setup.papers({ action: "search", query: "busy" })).refused, /arXiv did not answer/);
  const open = await setup.papers({ action: "search", query: "x", source: "openalex" });
  assert.deepEqual([open.items[0].abstract, open.items[0].citedBy], ["one two", 3]);
  assert.match((await setup.papers({ action: "search", query: " " })).refused, /Enter a title/);
  const { recent } = await workbench.api("GET", "/network");
  assert.ok(recent.some((item) => item.path.startsWith("/export.arxiv.org/")), "every lookup is on the network log");
});

test("references are checked where each is registered, and one nobody has is said not to exist", async () => {
  const setup = await bed();
  const { items } = await setup.papers({ action: "check", references: ["（10.1234/real）。", "https://doi.org/10.48550/arXiv.2211.00593", "10.5281/zenodo.1", "A real paper", "Interpretability in the Wild", "10.1234/made-up", "A paper I remember", "arXiv:9999.99999"] });
  assert.deepEqual(items.map((item) => [item.exists, item.paper?.title]), [
    [true, "A Real Paper"],
    [true, "Interpretability in the Wild"],
    [true, "A Data Set"],
    [true, "A Real Paper"],
    [true, "Interpretability in the Wild"],
    [false, undefined],
    [null, undefined],
    [false, undefined],
  ], JSON.stringify(items));
  assert.match(items[6].reason, /no proof that there is none/);
  assert.equal(items[6].closest[0].title, "A Real Paper");
  assert.equal(items[1].paper.abstract, undefined, "a check says what it is, no more");
  assert.match((await setup.papers({ action: "check", references: [] })).refused, /1 to 20/);
});

test("a reference is recognized however it is written, and one at another agency is said to exist", async () => {
  const setup = await bed();
  const real = ["doi: 10.1234/real", "DOI:10.1234/real.", "http://dx.doi.org/10.1234/real", "Lin, A. (2020). A Real Paper. https://www.doi.org/10.1234/real)"];
  const preprints = ["arXiv preprint arXiv:2211.00593", "arXiv: 2211.00593 [cs.LG]", "https://arxiv.org/html/2211.00593", "http://arxiv.org/pdf/2211.00593v2/"];
  const before = asked.filter(([host]) => host === "export.arxiv.org").length;
  const { items } = await setup.papers({ action: "check", references: [...real, ...preprints, "10.6245/jlis"] });
  assert.deepEqual(items.map((item) => item.exists), Array(9).fill(true), JSON.stringify(items));
  assert.deepEqual(items.slice(0, 8).map((item) => item.paper.title), [...Array(4).fill("A Real Paper"), ...Array(4).fill("Interpretability in the Wild")]);
  assert.match(items[8].reason, /another|whose records are not read/);
  assert.equal(asked.filter(([host]) => host === "export.arxiv.org").length - before, 1, "arXiv is asked once for all of its own");
});

test("the library's search answers the same for every source, and finds a preprint by the DOI arXiv gave it", async () => {
  const setup = await bed();
  const search = (query, more) => workbench.api("POST", `/projects/${setup.project.id}/research/literature/search`, { query, ...more });
  const [first] = (await search("circuits", { source: "arxiv" })).items;
  assert.deepEqual([first.title, first.authors, first.year, first.venue], ["Interpretability in the Wild", "K. Wang", "2022", "arXiv 2211.00593"]);
  const [preprint] = (await search("10.48550/arXiv.2211.00593", { exact: true })).items;
  assert.deepEqual([preprint.title, preprint.doi], ["Interpretability in the Wild", "10.48550/arXiv.2211.00593"], "the DOI that was looked up, which the library compares with its own");
  assert.equal((await search("10.5281/zenodo.1", { exact: true })).items[0].venue, "Zenodo");
  assert.deepEqual((await search("10.1234/nothing", { exact: true })).items, []);
});
