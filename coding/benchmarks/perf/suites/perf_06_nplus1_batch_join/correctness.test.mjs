import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const target = process.argv[2] || "./baseline.ts";
const mod = await import(pathToFileURL(path.resolve(target)).href);
const { hydrateApplications } = mod;

assert.equal(typeof hydrateApplications, "function");

const input = {
  workspaces: [
    { id: "w1", name: "Core", archived: false },
    { id: "w2", name: "Old", archived: true },
  ],
  people: [
    { id: "p1", firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
    { id: "p2", firstName: "Alan", lastName: "Turing", email: "alan@example.com" },
  ],
  companies: [{ id: "c1", name: "Analytical Inc", domain: "analytical.io" }],
  notes: [
    { id: "n1", applicationId: "a1", createdAt: 100 },
    { id: "n2", applicationId: "a1", createdAt: 250 },
    { id: "n3", applicationId: "a1", createdAt: 150 },
    { id: "n4", applicationId: "a3", createdAt: 500 },
  ],
  applications: [
    { id: "a1", workspaceId: "w1", personId: "p1", companyId: "c1", stage: "interview" },
    { id: "a2", workspaceId: "w2", personId: "p2", companyId: null, stage: "applied" },
    { id: "a3", workspaceId: "w1", personId: "p2", companyId: "c_missing", stage: "offer" },
    { id: "a4", workspaceId: "w_missing", personId: "p1", companyId: "c1", stage: "applied" },
    { id: "a5", workspaceId: "w1", personId: "p_missing", companyId: "c1", stage: "applied" },
  ],
};

// Default excludes archived workspaces
assert.deepEqual(hydrateApplications(input), [
  {
    id: "a1",
    workspaceName: "Core",
    personName: "Ada Lovelace",
    personEmail: "ada@example.com",
    companyName: "Analytical Inc",
    companyDomain: "analytical.io",
    stage: "interview",
    noteCount: 3,
    latestNoteAt: 250,
  },
  {
    id: "a3",
    workspaceName: "Core",
    personName: "Alan Turing",
    personEmail: "alan@example.com",
    companyName: null,
    companyDomain: null,
    stage: "offer",
    noteCount: 1,
    latestNoteAt: 500,
  },
]);

// includeArchived = true includes a2 with 0 notes
const withArch = hydrateApplications({ ...input, includeArchived: true });
assert.equal(withArch.length, 3);
assert.deepEqual(withArch[1], {
  id: "a2",
  workspaceName: "Old",
  personName: "Alan Turing",
  personEmail: "alan@example.com",
  companyName: null,
  companyDomain: null,
  stage: "applied",
  noteCount: 0,
  latestNoteAt: null,
});

console.log(`PASS perf_06_nplus1_batch_join (${path.basename(target)})`);
