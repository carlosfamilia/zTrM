import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const require = createRequire(import.meta.url);
const { verifyReleaseArtifacts } = require("../../scripts/verify-release-artifacts.cjs");
const projectRoot = join(__dirname, "../..");
const manifest = JSON.parse(readFileSync(join(projectRoot, "manifest.json"), "utf8"));

let tempRoot;

afterEach(() => {
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
  tempRoot = null;
});

describe("release artifact verification", () => {
  it("accepts an update manifest that matches the exact XPI digest", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "ztrm-release-artifacts-"));
    const xpiPath = join(tempRoot, `zTrM-${manifest.version}.xpi`);
    const updatesPath = join(tempRoot, "updates.json");
    const xpiBytes = Buffer.from("immutable test xpi");
    const digest = createHash("sha256").update(xpiBytes).digest("hex");
    writeFileSync(xpiPath, xpiBytes);
    writeFileSync(
      updatesPath,
      JSON.stringify({
        addons: {
          [manifest.applications.zotero.id]: {
            updates: [{
              version: manifest.version,
              update_link:
                `https://github.com/carlosfamilia/zTrM/releases/download/v${manifest.version}/zTrM-${manifest.version}.xpi`,
              update_hash: { hash: `sha256:${digest}`, hash_type: "sha256" },
            }],
          },
        },
      })
    );

    expect(verifyReleaseArtifacts({
      xpiPath,
      updatesPath,
      manifestPath: join(projectRoot, "manifest.json"),
    }).sha256).toBe(digest);
  });

  it("rejects a manifest whose digest does not match the XPI", () => {
    tempRoot = mkdtempSync(join(tmpdir(), "ztrm-release-artifacts-"));
    const xpiPath = join(tempRoot, `zTrM-${manifest.version}.xpi`);
    const updatesPath = join(tempRoot, "updates.json");
    writeFileSync(xpiPath, "immutable test xpi");
    writeFileSync(
      updatesPath,
      JSON.stringify({
        addons: {
          [manifest.applications.zotero.id]: {
            updates: [{
              version: manifest.version,
              update_link:
                `https://github.com/carlosfamilia/zTrM/releases/download/v${manifest.version}/zTrM-${manifest.version}.xpi`,
              update_hash: { hash: "sha256:tampered", hash_type: "sha256" },
            }],
          },
        },
      })
    );

    expect(() => verifyReleaseArtifacts({
      xpiPath,
      updatesPath,
      manifestPath: join(projectRoot, "manifest.json"),
    })).toThrow(/does not match/);
  });
});
