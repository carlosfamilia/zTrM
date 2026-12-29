#!/usr/bin/env node

/**
 * Static syntax gate for product and release-script JavaScript.
 * This deliberately parses files without executing them or requiring Zotero.
 */

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const projectRoot = path.resolve(__dirname, "..");

function collectFiles(directory, extension) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath, extension));
    } else if (entry.isFile() && fullPath.endsWith(extension)) {
      files.push(fullPath);
    }
  }
  return files;
}

const files = [
  path.join(projectRoot, "bootstrap.js"),
  ...collectFiles(path.join(projectRoot, "src"), ".js"),
  ...collectFiles(path.join(projectRoot, "scripts"), ".cjs"),
].sort();

for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || `Syntax check failed: ${file}\n`);
    process.exit(result.status || 1);
  }
}

console.log(`[static-check] ${files.length} JavaScript file(s) parsed successfully`);
