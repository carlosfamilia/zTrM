#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const errors = [];
const warnings = [];
const releaseMode = process.argv.includes("--release");
const zotero = manifest.applications?.zotero || {};
const expectedUpdateUrl =
  "https://github.com/carlosfamilia/zTrM/releases/download/release/updates.json";

if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(manifest.version || "")) {
  errors.push("manifest.version must be a semantic version");
}
if (!zotero.id) errors.push("applications.zotero.id is required");
if (zotero.strict_min_version !== "9.0" || zotero.strict_max_version !== "11.0.*") {
  errors.push("Zotero compatibility must span 9.0 through 11.0.*");
}

const updateUrl = zotero.update_url || "";
if (!updateUrl.startsWith("https://")) {
  errors.push("applications.zotero.update_url must use HTTPS");
}
if (/\/tmp\/|localhost|127\.0\.0\.1/i.test(updateUrl)) {
  const message = "update_url points to a staging or temporary endpoint";
  if (releaseMode) errors.push(message);
  else warnings.push(message);
}
if (updateUrl !== expectedUpdateUrl) {
  const message = `applications.zotero.update_url must be ${expectedUpdateUrl}`;
  if (releaseMode) errors.push(message);
  else warnings.push(message);
}

const clientSource = fs.readFileSync(
  path.join(root, "src/remarkable/rm-client.js"),
  "utf8"
);
const httpHelperCount = (clientSource.match(/async function _httpRequest\(/g) || []).length;
const httpOnceHelperCount = (clientSource.match(/function _httpRequestOnce\(/g) || []).length;
const channelCount = (clientSource.match(/@mozilla\.org\/network\/http-channel;1/g) || []).length;
if (httpHelperCount !== 1 || httpOnceHelperCount !== 1 || channelCount !== 0) {
  errors.push(
    `rm-client must have one centralized native-fetch HTTP boundary; ` +
    `found _httpRequest=${httpHelperCount}, _httpRequestOnce=${httpOnceHelperCount}, ` +
    `Mozilla channels=${channelCount}`
  );
}

for (const warning of warnings) console.warn(`[preflight-release] WARNING: ${warning}`);
if (errors.length) {
  for (const error of errors) console.error(`[preflight-release] ERROR: ${error}`);
  process.exit(1);
}
console.log(`[preflight-release] PASSED${releaseMode ? " (release mode)" : ""}`);
