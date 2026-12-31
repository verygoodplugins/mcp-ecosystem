import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  buildManagedBaseline,
  getServerConfig,
  getPolicy,
  renderManagedFiles,
  resolveServerProfiles,
  writeManagedFiles,
} from "../lib/ecosystem-config.mjs";

const typescriptServerTemplate = "templates/typescript/src/index.ts.template";

function assertNoVersionUpdateWildcardGroup(dependabotConfig) {
  const groupsSection =
    dependabotConfig.match(
      /\n    groups:\n([\s\S]*?)\n    commit-message:/,
    )?.[1] ?? "";
  const groupBlocks = groupsSection.split(/\n      (?=[a-z0-9-]+:)/);

  for (const groupBlock of groupBlocks) {
    if (
      groupBlock.includes("applies-to: version-updates") &&
      /patterns:\n(?:\s+- .+\n)*\s+- "\*"/.test(groupBlock)
    ) {
      assert.fail(
        `Version-update group must not match every npm package:\n${groupBlock}`,
      );
    }
  }
}

test("Stream Deck enforces both Python scans when workflows are regenerated", () => {
  const files = renderManagedFiles(getServerConfig("streamdeck-mcp"));
  const security = files[".github/workflows/security.yml"];

  assert.match(security, /run: pip install pip-audit 'setuptools>=84\.1\.0'/);
  assert.match(security, /run: pip-audit\n/);
  assert.match(security, /run: bandit -r \. -x \.\/\.venv -ll\n/);
  assert.doesNotMatch(security, /continue-on-error: true/);
});

test("other root scans retain Bandit's configured exclusions", () => {
  const files = renderManagedFiles(getServerConfig("robinhood-mcp"));
  assert.match(files[".github/workflows/security.yml"], /run: bandit -r \. -ll\n/);
});

test("AutoMem audits its lockfile without executing dependency scripts", () => {
  const files = renderManagedFiles(getServerConfig("mcp-automem"));
  const security = files[".github/workflows/security.yml"];

  assert.match(security, /run: npm ci --ignore-scripts\n/);
  assert.match(security, /run: npm audit --audit-level=high\n/);
  assert.doesNotMatch(security, /continue-on-error: true/);
});

test("renders monorepo python managed files from inventory-style config", () => {
  const server = {
    name: "whatsapp-mcp",
    type: "python",
    packageLayout: "monorepo",
    packagePath: "whatsapp-mcp-server",
    ciProfile: "py-monorepo",
    releaseProfile: "pypi-oidc",
    securityProfile: "bandit-root",
    templateTier: "compatible",
    propagate: true,
    coverageTargets: ["main", "whatsapp", "audio"],
    dependabot: {
      ecosystems: [
        { packageEcosystem: "pip", directory: "/whatsapp-mcp-server" },
        { packageEcosystem: "gomod", directory: "/whatsapp-bridge" },
        { packageEcosystem: "github-actions", directory: "/" },
      ],
    },
  };

  const profiles = resolveServerProfiles(server);
  const files = renderManagedFiles(server, profiles);

  assert.equal(profiles.ci.id, "py-monorepo");
  assert.match(
    files[".github/workflows/ci.yml"],
    /working-directory: whatsapp-mcp-server/,
  );
  assert.match(
    files[".github/workflows/ci.yml"],
    /pytest --cov=main --cov=whatsapp --cov=audio --cov-report=xml/,
  );
  assert.match(files[".github/workflows/ci.yml"], /name: Python CI/);
  assert.match(
    files[".github/workflows/ci.yml"],
    /merge_group:\n    types: \[checks_requested\]/,
  );
  assert.match(
    files[".github/workflows/ci.yml"],
    /files: whatsapp-mcp-server\/coverage\.xml/,
  );
  assert.match(files[".github/dependabot.yml"], /package-ecosystem: "gomod"/);
  assert.match(
    files[".github/dependabot.yml"],
    /directory: "\/whatsapp-mcp-server"/,
  );
  assert.doesNotMatch(files[".github/dependabot.yml"], /dev-dependencies:/);
  assert.doesNotMatch(files[".github/dependabot.yml"], /runtime-dependencies:/);
  assert.match(files[".github/dependabot.yml"], /open-pull-requests-limit: 2/);
  assert.match(files[".github/workflows/pr-title.yml"], /name: PR Title/);
  assert.match(files[".github/workflows/pr-title.yml"], /name: Lint PR Title/);
  assert.match(
    files[".github/workflows/dependabot-auto-merge.yml"],
    /name: Dependabot Auto-Merge/,
  );
  assert.match(
    files[".github/workflows/dependabot-auto-merge.yml"],
    /uses: verygoodplugins\/\.github\/\.github\/workflows\/dependabot-auto-merge\.yml@main/,
  );
  assert.match(
    files[".github/workflows/dependabot-auto-merge.yml"],
    /workflow_run:\n\s+workflows: \["CI"\]\n\s+types: \[completed\]/,
  );
  assert.match(
    files[".github/workflows/dependabot-auto-merge.yml"],
    /issues: write/,
  );
  assert.match(
    files[".github/workflows/dependabot-auto-merge.yml"],
    /github\.event_name == 'workflow_run'/,
  );
  assert.match(
    files[".github/workflows/dependabot-auto-merge.yml"],
    /github\.event\.workflow_run\.event == 'pull_request_target'/,
  );
  // All three secrets must be forwarded: a called workflow only receives what its
  // caller passes, so forwarding GH_TOKEN alone withholds the GitHub App secrets the
  // reusable workflow mints its merge token from, and auto-merge silently stops
  // triggering push-triggered workflows.
  for (const secret of [
    "GH_TOKEN",
    "AUTOMERGE_APP_CLIENT_ID",
    "AUTOMERGE_APP_PRIVATE_KEY",
  ]) {
    assert.match(
      files[".github/workflows/dependabot-auto-merge.yml"],
      new RegExp(`${secret}: \\$\\{\\{ secrets\\.${secret} \\}\\}`),
    );
  }
  // Explicitly, never as an inherit directive: that would expose every
  // caller-accessible secret to a reusable workflow tracked at a mutable @main.
  // Anchored to a directive line so the comment explaining this does not match.
  assert.doesNotMatch(
    files[".github/workflows/dependabot-auto-merge.yml"],
    /^\s*secrets: inherit\s*$/m,
  );
});

test("renders a stable single-node TypeScript CI check and scoped npm Dependabot groups", () => {
  const server = {
    name: "mcp-evernote",
    type: "typescript",
    packageLayout: "root",
    packagePath: ".",
    ciProfile: "ts-vitest",
    releaseProfile: "release-please-manifest",
    securityProfile: "strict",
    templateTier: "compatible",
    propagate: true,
  };

  const profiles = resolveServerProfiles(server);
  const files = renderManagedFiles(server, profiles);
  const ci = files[".github/workflows/ci.yml"];
  const dependabot = files[".github/dependabot.yml"];

  assert.match(ci, /name: test/);
  assert.match(ci, /merge_group:\n    types: \[checks_requested\]/);
  assert.match(ci, /node-version: "24"/);
  assert.match(
    ci,
    /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1/,
  );
  assert.match(
    ci,
    /actions\/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1/,
  );
  assert.doesNotMatch(ci, /matrix:/);
  assert.doesNotMatch(ci, /matrix\.node-version/);
  assert.doesNotMatch(ci, /node-version:\s*["']?(?:18|20|22)["']?/);

  assert.match(
    dependabot,
    /security-updates:[\s\S]*applies-to: security-updates/,
  );
  assert.match(dependabot, /security-updates:[\s\S]*patterns:\n\s+- "\*"/);
  assert.match(
    dependabot,
    /production-minor-patch:[\s\S]*dependency-type: "production"[\s\S]*update-types:\n\s+- "minor"\n\s+- "patch"/,
  );
  assert.match(dependabot, /development-minor-patch:[\s\S]*exclude-patterns:/);
  assert.match(dependabot, /eslint-minor-patch:/);
  assert.match(dependabot, /typescript-minor-patch:/);
  assert.match(dependabot, /test-tooling-minor-patch:/);
  const vitestGroup = dependabot.match(
    /      vitest-updates:\n([\s\S]*?)(?=^      [a-z])/m,
  )[1];
  assert.match(vitestGroup, /"@vitest\/\*"/);
  assert.match(vitestGroup, /"vitest"/);
  assert.match(vitestGroup, /"major"\n\s+- "minor"\n\s+- "patch"/);
  const otherTestGroup = dependabot.match(
    /      test-tooling-minor-patch:\n([\s\S]*?)(?=^      [a-z])/m,
  )[1];
  assert.doesNotMatch(otherTestGroup, /vitest/);
  const ignores = dependabot.match(/\n    ignore:\n([\s\S]*?)\n    groups:/)[1];
  assert.match(ignores, /dependency-name: "@types\/node"/);
  assert.match(ignores, /"version-update:semver-major"/);
  assert.equal((ignores.match(/dependency-name:/g) ?? []).length, 1);
  assertNoVersionUpdateWildcardGroup(dependabot);
});

test("TypeScript starter declarations match its runtime and CI major", () => {
  const starter = JSON.parse(
    fs.readFileSync("templates/typescript/package.json.template", "utf8"),
  );
  const runtimeMajor = starter.engines.node.match(/\d+/)[0];
  const declarationMajor =
    starter.devDependencies["@types/node"].match(/\d+/)[0];
  assert.equal(declarationMajor, runtimeMajor);
  assert.equal(
    getPolicy().ciProfiles["ts-vitest"].nodeVersions[0],
    runtimeMajor,
  );
});

test("TypeScript starter models safe MCP v2 tool contracts", () => {
  const template = fs.readFileSync(typescriptServerTemplate, "utf8");
  const agentTemplate = fs.readFileSync(
    path.resolve("templates/typescript/AGENTS.md.template"),
    "utf8",
  );

  assert.match(template, /serveStdio\(/);
  assert.match(template, /title:/);
  assert.match(template, /inputSchema:/);
  assert.match(template, /outputSchema:/);
  assert.match(template, /structuredContent:/);
  assert.match(template, /isError: true/);
  assert.match(template, /readOnlyHint: true/);
  assert.match(template, /function requireApiKey\(\): string/);
  assert.match(
    template,
    /async \(\{ query \}\) => \{[\s\S]*?requireApiKey\(\);/,
  );
  assert.match(agentTemplate, /Validate required configuration lazily/);
  assert.doesNotMatch(agentTemplate, /configuration at startup/);
});

test("renders GitHub Packages mirror publish job for TypeScript releases", () => {
  const server = {
    name: "mcp-evernote",
    type: "typescript",
    packageLayout: "root",
    packagePath: ".",
    ciProfile: "ts-vitest",
    releaseProfile: "release-please-manifest",
    securityProfile: "strict",
    templateTier: "compatible",
    propagate: true,
  };

  const profiles = resolveServerProfiles(server);
  const files = renderManagedFiles(server, profiles);
  const releaseWorkflow = files[".github/workflows/release-please.yml"];

  assert.match(releaseWorkflow, /npm publish --provenance --access public/);
  assert.match(
    releaseWorkflow,
    /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1/,
  );
  assert.match(
    releaseWorkflow,
    /actions\/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1/,
  );
  assert.match(
    releaseWorkflow,
    /googleapis\/release-please-action@45996ed1f6d02564a971a2fa1b5860e934307cf7/,
  );
  assert.match(releaseWorkflow, /permissions: \{\}/);
  assert.match(releaseWorkflow, /npm ci --ignore-scripts/);
  assert.doesNotMatch(releaseWorkflow, /cache: "npm"/);
  assert.match(releaseWorkflow, /npm ci/);
  assert.doesNotMatch(
    releaseWorkflow,
    /ACTIONS_ALLOW_USE_UNSECURE_NODE_VERSION/,
  );
  assert.match(releaseWorkflow, /gh-packages-publish:/);
  assert.match(releaseWorkflow, /needs: \[release-please, npm-publish\]/);
  assert.match(releaseWorkflow, /packages: write/);
  assert.match(releaseWorkflow, /continue-on-error: true/);
  assert.match(
    releaseWorkflow,
    /registry-url: "https:\/\/npm\.pkg\.github\.com"/,
  );
  assert.match(releaseWorkflow, /scope: "@verygoodplugins"/);
  assert.match(
    releaseWorkflow,
    /NODE_AUTH_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/,
  );
});

test("writes manifest release metadata synchronized with package.json", () => {
  const repoRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "mcp-release-metadata-"),
  );
  fs.writeFileSync(
    path.join(repoRoot, "package.json"),
    JSON.stringify({ version: "2.3.4" }),
  );
  const server = {
    name: "mcp-evernote",
    type: "typescript",
    packageLayout: "root",
    packagePath: ".",
    ciProfile: "ts-vitest",
    releaseProfile: "release-please-manifest",
    securityProfile: "strict",
    templateTier: "compatible",
    propagate: true,
  };
  const profiles = resolveServerProfiles(server);

  writeManagedFiles({ repoRoot, server, profiles });

  assert.equal(
    JSON.parse(
      fs.readFileSync(
        path.join(repoRoot, ".release-please-manifest.json"),
        "utf8",
      ),
    )["."],
    "2.3.4",
  );
  assert.equal(
    JSON.parse(
      fs.readFileSync(
        path.join(repoRoot, "release-please-config.json"),
        "utf8",
      ),
    ).packages["."]["release-type"],
    "node",
  );
});

test("AutoMem keeps its launcher version updates during propagation", (t) => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "automem-release-"));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const server = getServerConfig("mcp-automem");
  const config = path.join(repoRoot, "release-please-config.json");
  const original = JSON.stringify({ "extra-files": ["get.sh"] });
  fs.writeFileSync(config, original);
  fs.writeFileSync(path.join(repoRoot, "package.json"), '{"version":"1.2.3"}');

  const files = writeManagedFiles({
    repoRoot,
    server,
    profiles: resolveServerProfiles(server),
  });

  assert.equal(fs.readFileSync(config, "utf8"), original);
  assert.equal(files["release-please-config.json"], undefined);
  assert.equal(JSON.parse(files[".release-please-manifest.json"])["."], "1.2.3");
  assert.ok(files[".github/workflows/release-please.yml"]);
});

test("renders structured docs dispatch for TypeScript releases when configured", () => {
  const server = {
    name: "mcp-automem",
    type: "typescript",
    packageLayout: "root",
    packagePath: ".",
    ciProfile: "ts-vitest",
    releaseProfile: "release-please-manifest",
    securityProfile: "strict",
    templateTier: "compatible",
    propagate: true,
    docsDispatch: {
      repository: "verygoodplugins/automem-website",
      eventType: "docs-update",
      fileDocMapUrl:
        "https://raw.githubusercontent.com/verygoodplugins/automem-website/main/scripts/file-doc-map.json",
    },
  };

  const profiles = resolveServerProfiles(server);
  const files = renderManagedFiles(server, profiles);
  const releaseWorkflow = files[".github/workflows/release-please.yml"];

  assert.match(releaseWorkflow, /docs-dispatch:/);
  assert.match(
    releaseWorkflow,
    /DOCS_REPOSITORY: verygoodplugins\/automem-website/,
  );
  assert.match(releaseWorkflow, /DOCS_EVENT_TYPE: docs-update/);
  assert.match(
    releaseWorkflow,
    /FILE_DOC_MAP_URL: "https:\/\/raw\.githubusercontent\.com\/verygoodplugins\/automem-website\/main\/scripts\/file-doc-map\.json"/,
  );
  assert.match(releaseWorkflow, /grep -v -xF "\$CURR_TAG"/);
  assert.match(
    releaseWorkflow,
    /repos\/\$DOCS_REPOSITORY\/dispatches" --input -/,
  );
  assert.match(
    releaseWorkflow,
    /changed_files: \(\$changed_files \| fromjson\)/,
  );
  assert.match(
    releaseWorkflow,
    /affected_docs: \(try \(\$affected_docs \| fromjson\) catch \$affected_docs\)/,
  );
  assert.match(releaseWorkflow, /compare_url: \$compare_url/);
});

test("renders GitHub hygiene files when hygieneTemplates feature is enabled", () => {
  const server = {
    name: "mcp-evernote",
    type: "typescript",
    packageLayout: "root",
    packagePath: ".",
    ciProfile: "ts-vitest",
    releaseProfile: "release-please-manifest",
    securityProfile: "strict",
    templateTier: "compatible",
    propagate: true,
  };

  const files = renderManagedFiles(server);

  assert.match(files[".github/CODEOWNERS"], /@jack-arturo/);
  assert.match(files[".github/SECURITY.md"], /Security Policy/);
  assert.match(files[".github/SECURITY.md"], /security\/advisories\/new/);
  assert.match(files[".github/PULL_REQUEST_TEMPLATE.md"], /## Summary/);
  assert.match(
    files[".github/ISSUE_TEMPLATE/config.yml"],
    /blank_issues_enabled: false/,
  );
  assert.match(
    files[".github/ISSUE_TEMPLATE/bug_report.yml"],
    /name: Bug report/,
  );
  assert.match(
    files[".github/ISSUE_TEMPLATE/feature_request.yml"],
    /name: Feature request/,
  );
});

test("hygiene files render for python servers too", () => {
  const server = {
    name: "mcp-weather",
    type: "python",
    packageLayout: "root",
    packagePath: ".",
    ciProfile: "py-src-layout",
    releaseProfile: "pypi-oidc",
    securityProfile: "strict",
    templateTier: "compatible",
    propagate: true,
  };

  const files = renderManagedFiles(server);

  assert.match(files[".github/CODEOWNERS"], /@jack-arturo/);
  assert.match(files[".github/SECURITY.md"], /Security Policy/);
  assert.match(files[".github/PULL_REQUEST_TEMPLATE.md"], /pytest/);
  assert.match(
    files[".github/ISSUE_TEMPLATE/bug_report.yml"],
    /Python version/,
  );
});

test("renders release-please simple workflow for jest repos", () => {
  const server = {
    name: "mcp-freescout",
    type: "typescript",
    packageLayout: "root",
    packagePath: ".",
    ciProfile: "ts-jest",
    releaseProfile: "release-please-simple",
    securityProfile: "strict",
    templateTier: "compatible",
    propagate: true,
    allowOverrides: ["eslintConfig", "vitestConfig"],
  };

  const profiles = resolveServerProfiles(server);
  const files = renderManagedFiles(server, profiles);

  assert.equal(profiles.release.id, "release-please-simple");
  assert.match(files[".github/workflows/ci.yml"], /jobs:\n  test:/);
  assert.match(files[".github/workflows/ci.yml"], /run: npm test/);
  assert.doesNotMatch(files[".github/workflows/ci.yml"], /test:coverage/);
  assert.match(
    files[".github/workflows/release-please.yml"],
    /release-type: node/,
  );
  assert.doesNotMatch(
    files[".github/workflows/release-please.yml"],
    /manifest-file/,
  );
  assert.equal(files["eslint.config.mjs"], undefined);
  assert.equal(files["vitest.config.ts"], undefined);
});

test("does not render vitest config for ts-jest repos by profile", () => {
  const server = {
    name: "mcp-local-wp",
    type: "typescript",
    packageLayout: "root",
    packagePath: ".",
    ciProfile: "ts-jest",
    releaseProfile: "release-please-simple",
    securityProfile: "strict",
    templateTier: "compatible",
    propagate: true,
  };

  const profiles = resolveServerProfiles(server);
  const files = renderManagedFiles(server, profiles);

  assert.match(files[".github/workflows/ci.yml"], /jobs:\n  test:/);
  assert.equal(files["vitest.config.ts"], undefined);
  assert.match(files[".github/workflows/ci.yml"], /run: npm test/);
  assert.doesNotMatch(files[".github/workflows/ci.yml"], /test:coverage/);
});

test("inventory assigns CI profiles that match each downstream test command", () => {
  const expectedProfiles = {
    "mcp-evernote": {
      id: "ts-jest-coverage",
      requiredScripts: ["lint", "build", "test", "test:coverage"],
      coverageCommand: "npm run test:coverage",
    },
    "mcp-toggl": {
      id: "ts-vitest",
      requiredScripts: ["lint", "build", "test", "test:coverage"],
      coverageCommand: "npm run test:coverage",
    },
    "mcp-local-wp": {
      id: "ts-vitest",
      requiredScripts: ["lint", "build", "test", "test:coverage"],
      coverageCommand: "npm run test:coverage",
    },
    "mcp-edd": {
      id: "ts-jest-integration",
      requiredScripts: ["lint", "build", "test", "test:integration"],
      coverageCommand: undefined,
    },
  };

  for (const [name, expected] of Object.entries(expectedProfiles)) {
    const server = getServerConfig(name);
    const profiles = resolveServerProfiles(server);
    const ci = renderManagedFiles(server, profiles)[".github/workflows/ci.yml"];

    assert.equal(profiles.ci.id, expected.id, name);
    assert.deepEqual(
      profiles.ci.requiredScripts,
      expected.requiredScripts,
      name,
    );
    assert.equal(profiles.ci.coverageCommand, expected.coverageCommand, name);
    assert.match(ci, /run: npm test/, name);
    if (expected.coverageCommand) {
      assert.match(ci, new RegExp(`run: ${expected.coverageCommand}`), name);
    } else {
      assert.doesNotMatch(ci, /test:coverage/, name);
    }
  }
});

test("only Vitest profiles adopt the central TypeScript and ESLint baseline", () => {
  const templateData = {
    engines: { node: ">=24.0.0" },
    dependencies: {},
    devDependencies: {
      "@eslint/js": "^10.0.1",
      eslint: "^10.8.1",
      typescript: "^6.0.3",
      "typescript-eslint": "^8.67.0",
      vitest: "^4.1.10",
    },
  };

  for (const profileId of [
    "ts-jest",
    "ts-jest-coverage",
    "ts-jest-integration",
    "ts-node-smoke",
  ]) {
    const baseline = buildManagedBaseline(
      { name: "mcp-jest", type: "typescript", ciProfile: profileId },
      {
        ci: getPolicy().ciProfiles[profileId],
      },
      templateData,
    );
    assert.deepEqual(baseline.devDependencies, {}, profileId);
  }

  const vitestBaseline = buildManagedBaseline(
    { name: "mcp-vitest", type: "typescript", ciProfile: "ts-vitest" },
    { ci: getPolicy().ciProfiles["ts-vitest"] },
    templateData,
  );
  assert.deepEqual(
    vitestBaseline.devDependencies,
    templateData.devDependencies,
  );
});

test("renders extension release and integration CI for mcp-edd style repos", () => {
  const server = {
    name: "mcp-edd",
    type: "typescript",
    packageLayout: "root",
    packagePath: ".",
    ciProfile: "ts-jest-integration",
    releaseProfile: "release-please-manifest-extension",
    securityProfile: "strict",
    templateTier: "compatible",
    propagate: true,
    desktopExtension: true,
    integrationTestSecrets: ["EDD_API_URL", "EDD_API_KEY", "EDD_API_TOKEN"],
  };

  const profiles = resolveServerProfiles(server);
  const files = renderManagedFiles(server, profiles);

  assert.match(files[".github/workflows/ci.yml"], /Integration tests/);
  assert.match(files[".github/workflows/ci.yml"], /EDD_API_URL/);
  assert.match(
    files[".github/workflows/release-please.yml"],
    /build-extension:/,
  );
  assert.match(
    files[".github/workflows/release-please.yml"],
    /npm run build:extension/,
  );
});

test("renders FreeScout integration as a secret-mapped non-blocking job", () => {
  const server = getServerConfig("mcp-freescout");
  const profiles = resolveServerProfiles(server);

  assert.equal(profiles.ci.id, "ts-vitest-integration-nonblocking");
  assert.equal(profiles.release.id, "release-please-manifest");
  assert.deepEqual(profiles.ci.requiredScripts, [
    "lint",
    "build",
    "test",
    "test:coverage",
    "test:integration",
  ]);
  assert.deepEqual(profiles.ci.managedBaseline.devDependencies, [
    "@eslint/js",
    "@vitest/coverage-v8",
    "eslint",
    "eslint-config-prettier",
    "prettier",
    "tsx",
    "typescript",
    "typescript-eslint",
    "vitest",
  ]);

  const files = renderManagedFiles(server, profiles);
  const ci = files[".github/workflows/ci.yml"];

  assert.match(ci, /run: npm run test:coverage/);
  assert.match(ci, /integration:\n    name: Integration \(non-blocking\)/);
  assert.match(ci, /needs: test/);
  assert.match(ci, /continue-on-error: true/);
  assert.match(ci, /FREESCOUT_URL: \$\{\{ secrets\.FREESCOUT_URL \}\}/);
  assert.match(ci, /FREESCOUT_API_KEY: \$\{\{ secrets\.FREESCOUT_API_KEY \}\}/);
  assert.match(ci, /run: npm run test:integration/);
  assert.match(files["vitest.config.ts"], /'tests\/integration\/\*\*'/);
  assert.match(
    files[".github/workflows/release-please.yml"],
    /manifest-file: "\.release-please-manifest\.json"/,
  );
  assert.match(
    files[".github/workflows/release-please.yml"],
    /mcp-registry-publish:[\s\S]*?id-token: write/,
  );
  assert.match(
    files[".github/workflows/release-please.yml"],
    /mcp-publisher login github-oidc/,
  );
  const releaseWorkflow = files[".github/workflows/release-please.yml"];
  const registryJob = releaseWorkflow.slice(
    releaseWorkflow.indexOf("  mcp-registry-publish:"),
  );
  assert.match(
    registryJob,
    /https:\/\/github\.com\/modelcontextprotocol\/registry\/releases\/download\/v1\.8\.1\/mcp-publisher_linux_amd64\.tar\.gz/,
  );
  assert.match(
    registryJob,
    /a06c9096dcb9727c13555b6be26c7effa707b01f06a4c561ba7a3635443cf2cc/,
  );
  assert.match(registryJob, /sha256sum --check --strict/);
  assert.doesNotMatch(registryJob, /npm exec/);
  assert.doesNotMatch(registryJob, /--package=mcp-publisher/);
  const npmPublishJob = releaseWorkflow.slice(
    releaseWorkflow.indexOf("  npm-publish:"),
    releaseWorkflow.indexOf("  gh-packages-publish:"),
  );
  const ghPackagesJob = releaseWorkflow.slice(
    releaseWorkflow.indexOf("  gh-packages-publish:"),
    releaseWorkflow.indexOf("  mcp-registry-publish:"),
  );
  assert.doesNotMatch(npmPublishJob, /cache: "npm"/);
  assert.doesNotMatch(ghPackagesJob, /cache: "npm"/);
});

test("renders go-aware monorepo workflows for whatsapp-mcp style repos", () => {
  const server = {
    name: "whatsapp-mcp",
    type: "python",
    packageLayout: "monorepo",
    packagePath: "whatsapp-mcp-server",
    ciProfile: "py-monorepo-go",
    releaseProfile: "release-please-manifest-go-artifacts",
    securityProfile: "bandit-root-go",
    templateTier: "compatible",
    propagate: true,
    goPackagePath: "whatsapp-bridge",
    goVersion: "1.25",
    versionCheckScript: ".github/scripts/check_versions.py",
    coverageTargets: ["main", "whatsapp", "audio"],
    dependabot: {
      ecosystems: [
        { packageEcosystem: "pip", directory: "/whatsapp-mcp-server" },
        { packageEcosystem: "gomod", directory: "/whatsapp-bridge" },
        { packageEcosystem: "github-actions", directory: "/" },
      ],
    },
  };

  const profiles = resolveServerProfiles(server);
  const files = renderManagedFiles(server, profiles);

  assert.match(files[".github/workflows/ci.yml"], /Version Consistency/);
  assert.match(files[".github/workflows/ci.yml"], /Go Lint/);
  assert.match(
    files[".github/workflows/security.yml"],
    /CodeQL Analysis \(Go\)/,
  );
  assert.match(files[".github/workflows/security.yml"], /govulncheck/);
  assert.match(
    files[".github/workflows/release-please.yml"],
    /Publish Release Artifacts/,
  );
  assert.match(
    files[".github/workflows/release-please.yml"],
    /ref: \$\{\{ needs\.release-please\.outputs\.sha \}\}/,
  );
  assert.match(
    files[".github/workflows/release-please.yml"],
    /tag_name: \$\{\{ needs\.release-please\.outputs\.tag_name \}\}/,
  );
  assert.match(
    files[".github/workflows/release.yml"],
    /Release \(Manual Fallback\)/,
  );
  assert.match(
    files[".github/workflows/release.yml"],
    /ref: \$\{\{ github\.event\.inputs\.tag \}\}/,
  );
  assert.match(
    files[".github/workflows/release.yml"],
    /GOOS=linux GOARCH=amd64/,
  );
});

// GitHub refuses `pull_request_target` in public repositories unless an Actions policy
// allows it for that workflow file. A refused run ends in `startup_failure` with no jobs,
// so the check never reports and nothing on the pull request says why. Anchored to a
// trigger line so the comment in the template explaining this does not match.
test("PR title workflow runs on pull_request, never pull_request_target", () => {
  for (const type of ["typescript", "python"]) {
    const workflow = renderManagedFiles({
      name: `mcp-${type}-sample`,
      type,
      templateTier: "compatible",
      propagate: true,
    })[".github/workflows/pr-title.yml"];

    assert.match(workflow, /^on:\n  pull_request:\n/m, type);
    assert.doesNotMatch(workflow, /^\s+pull_request_target:/m, type);
  }
});
