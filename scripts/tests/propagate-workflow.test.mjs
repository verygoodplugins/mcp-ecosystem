import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// The propagation workflow refreshes each server's lockfile with whatever npm its Node
// ships. On Node 22 that is npm 10, which crashes on mcp-pirsch's lockfile ("Cannot read
// properties of null (reading 'edgesOut')"). That failed every run of the workflow from
// 2026-09-07 to 2026-12-21. The managed servers build on the policy's Node version, so
// the workflow that rewrites their lockfiles has to run it too.
test("propagation workflow runs a Node version the policy targets", () => {
  const workflow = fs.readFileSync(
    ".github/workflows/propagate-templates.yml",
    "utf8",
  );
  const policy = JSON.parse(
    fs.readFileSync("config/ecosystem-policy.json", "utf8"),
  );
  const policyVersions = new Set(
    Object.values(policy.ciProfiles).flatMap(
      (profile) => profile.nodeVersions ?? [],
    ),
  );
  const [, workflowVersion] =
    workflow.match(/node-version: "?([0-9]+)"?/) ?? [];

  assert.ok(workflowVersion, "the workflow pins a Node version");
  assert.ok(
    policyVersions.has(workflowVersion),
    `Node ${workflowVersion} is not one of ${[...policyVersions].join(", ")}`,
  );
});
