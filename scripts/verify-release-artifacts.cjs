#!/usr/bin/env node
"use strict";

/**
 * Verify the immutable XPI and the update manifest as a release pair.
 *
 * The stable update channel is mutable by design, but it must never point at
 * an asset whose filename, version, URL, or digest differs from the artifact
 * produced by the same build.
 */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const projectRoot = path.resolve(__dirname, "..");

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  if (index === -1 || !process.argv[index + 1]) {
    throw new Error(`Missing required argument: ${name} <path>`);
  }
  return process.argv[index + 1];
}

function sha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function verifyReleaseArtifacts({ xpiPath, updatesPath, manifestPath }) {
  const manifest = readJson(manifestPath);
  const updates = readJson(updatesPath);
  const version = manifest.version;
  const extensionId = manifest.applications?.zotero?.id;
  const repository = "carlosfamilia/zTrM";
  const xpiName = `zTrM-${version}.xpi`;
  const expectedLink =
    `https://github.com/${repository}/releases/download/v${version}/${xpiName}`;
  const errors = [];

  if (!fs.statSync(xpiPath).isFile()) errors.push(`XPI is not a file: ${xpiPath}`);
  if (path.basename(xpiPath) !== xpiName) {
    errors.push(`XPI filename must be ${xpiName}`);
  }
  if (!extensionId) errors.push("manifest.json has no Zotero extension id");

  const actualHash = sha256(xpiPath);
  const addon = extensionId ? updates.addons?.[extensionId] : null;
  const update = addon?.updates?.find((candidate) => candidate.version === version);
  if (!update) {
    errors.push(`updates.json has no update entry for ${extensionId} version ${version}`);
  } else {
    if (update.update_link !== expectedLink) {
      errors.push(`update_link must be ${expectedLink}`);
    }
    if (update.update_hash?.hash_type !== "sha256") {
      errors.push("update_hash.hash_type must be sha256");
    }
    if (update.update_hash?.hash !== `sha256:${actualHash}`) {
      errors.push("update_hash does not match the built XPI SHA-256 digest");
    }
  }

  if (errors.length) {
    throw new Error(errors.join("\n"));
  }

  return {
    extensionId,
    version,
    xpiName,
    sha256: actualHash,
    updateLink: expectedLink,
  };
}

if (require.main === module) {
  try {
    const result = verifyReleaseArtifacts({
      xpiPath: path.resolve(argumentValue("--xpi")),
      updatesPath: path.resolve(argumentValue("--updates")),
      manifestPath: path.join(projectRoot, "manifest.json"),
    });
    console.log(
      `[release-artifacts] verified ${result.xpiName} ` +
        `sha256:${result.sha256} and its update manifest`
    );
  } catch (error) {
    console.error(`[release-artifacts] ERROR: ${error.message}`);
    process.exit(1);
  }
}

module.exports = { verifyReleaseArtifacts };
