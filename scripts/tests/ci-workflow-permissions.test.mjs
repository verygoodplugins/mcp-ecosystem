import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  getPolicy,
  renderManagedFiles,
  resolveServerProfiles,
} from "../lib/ecosystem-config.mjs";

const CI_WORKFLOW = ".github/workflows/ci.yml";

// A workflow with no `permissions:` key gets the repository's default token,
// which is read and write in most of the managed repositories. CI only checks
// code out and runs it, so every CI workflow asks for a read-only token.
function assertReadOnlyToken(workflow, label) {
  const lines = workflow.split("\n");
  const start = lines.indexOf("permissions:");
  assert.notEqual(start, -1, `${label}: no top-level permissions block`);

  const block = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith(" ")) break;
    block.push(line.trim());
  }
  assert.deepEqual(block, ["contents: read"], `${label}: top-level permissions`);

  // A job-level block replaces the top-level one for that job.
  assert.doesNotMatch(
    workflow,
    /^[ \t]+permissions:/m,
    `${label}: a job overrides the read-only token`,
  );
}

function renderCiFor(ciProfile) {
  const policy = getPolicy();
  // Opt out of every other managed file so only the CI workflow is rendered.
  const everythingButCi = policy.templateTiers.strict.filter(
    (feature) => feature !== "ciWorkflow",
  );
  const server = {
    name: `example-${ciProfile.id}`,
    type: ciProfile.language,
    ciProfile: ciProfile.id,
    packagePath: ciProfile.supportsGoBridge ? "example-server" : ".",
    goPackagePath: "example-bridge",
    allowOverrides: everythingButCi,
  };
  return renderManagedFiles(server, resolveServerProfiles(server))[CI_WORKFLOW];
}

test("every CI profile renders a workflow with a read-only token", () => {
  const profiles = Object.values(getPolicy().ciProfiles);
  assert.ok(profiles.length > 0, "the policy defines CI profiles");

  for (const ciProfile of profiles) {
    const workflow = renderCiFor(ciProfile);
    assert.ok(workflow, `${ciProfile.id}: renders a CI workflow`);
    assertReadOnlyToken(workflow, ciProfile.id);
  }
});

test("static CI templates ask for a read-only token", () => {
  for (const type of ["typescript", "python"]) {
    const templatePath = `templates/${type}/${CI_WORKFLOW}`;
    assertReadOnlyToken(fs.readFileSync(templatePath, "utf8"), templatePath);
  }
});
