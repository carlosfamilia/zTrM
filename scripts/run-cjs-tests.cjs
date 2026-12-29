#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const testsDirectory = path.resolve(__dirname, "..", "tests", "zotero");
const tests = fs.readdirSync(testsDirectory)
  .filter(name => name.endsWith(".test.cjs"))
  .sort();

if (!tests.length) {
  console.error("[cjs-tests] ERROR: no CJS tests found");
  process.exit(1);
}

for (const test of tests) {
  const result = spawnSync(process.execPath, [path.join(testsDirectory, test)], {
    stdio: "inherit",
  });
  if (result.status !== 0) {
    process.exit(result.status || 1);
  }
}

console.log(`[cjs-tests] ${tests.length} CJS test file(s) passed`);
