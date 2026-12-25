import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// README.md carries the human-readable server table and server-inventory.json the
// machine-readable one. They drifted apart for most of 2026: the table listed two
// servers the inventory never had and missed two it did.
function readmeCatalogServers() {
  const readme = fs.readFileSync("README.md", "utf8");
  const section = readme.split("## Our MCP Servers")[1]?.split(/\n## /)[0];
  assert.ok(section, "README.md has an 'Our MCP Servers' section");

  return section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .slice(2) // header row and its separator
    .map((row) => row.split("|")[1].trim())
    .map((cell) => cell.match(/^\[([^\]]+)\]/)?.[1] ?? cell);
}

test("README server table lists exactly the servers in server-inventory.json", () => {
  const inventory = JSON.parse(fs.readFileSync("server-inventory.json", "utf8"));

  assert.deepEqual(
    readmeCatalogServers().sort(),
    inventory.servers.map((server) => server.name).sort(),
  );
});
