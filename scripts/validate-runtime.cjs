#!/usr/bin/env node
"use strict";

/**
 * Validate the exact classic-script graph loaded by src/zTrM.js.
 *
 * Each module is parsed and executed in an isolated classic-script realm with
 * inert host stubs. Factory declarations are then collected into the same
 * registry used by the composition root. Isolation reflects the plugin's
 * deliberate factory boundary and prevents test-only CommonJS branches from
 * masking runtime failures.
 */

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const projectRoot = path.resolve(__dirname, "..");
const compositionPath = path.join(projectRoot, "src/zTrM.js");
const compositionSource = fs.readFileSync(compositionPath, "utf8");
const modulePaths = Array.from(
  compositionSource.matchAll(/this\._loadModule\(\s*["']([^"']+)["']\s*\)/g),
  match => match[1]
);

const expectedFactories = new Map([
  ["src/core/logger.js", ["createLogger"]],
  ["src/core/json-store.js", ["createJsonStore"]],
  ["src/core/transaction-log.js", ["createTransactionLog"]],
  ["src/core/models/document.js", ["createDocument"]],
  ["src/core/models/annotation.js", ["createAnnotation"]],
  ["src/core/models/sync-record.js", ["createSyncRecord"]],
  ["src/core/models/conflict.js", ["createConflict"]],
  ["src/core/models/operation.js", ["createOperation"]],
  ["src/remarkable/rm-auth.js", ["createRmAuth"]],
  ["src/remarkable/rm-client.js", ["createRmClient"]],
  ["src/remarkable/rm-index-codec.js", ["createRmIndexCodec"]],
  ["src/remarkable/rm-metadata.js", ["createRmMetadataParser"]],
  ["src/remarkable/rm-package-mutator.js", ["createRmPackageMutator"]],
  ["src/remarkable/rm-schema-validator.js", ["createRmSchemaValidator"]],
  ["src/remarkable/rm-annotation-parser.js", ["createRmAnnotationParser"]],
  ["src/remarkable/rm-native-writer.js", ["createRmNativeWriter"]],
  ["src/remarkable/rm-v6-decoder.js", ["createRmV6Decoder"]],
  ["src/sync/annotation-fingerprint.js", ["createAnnotationFingerprint"]],
  ["src/sync/annotation-sync-service.js", ["createAnnotationSyncService"]],
  ["src/sync/conflict-detector.js", ["createConflictDetector"]],
  ["src/sync/conflict-resolution-service.js", ["createConflictResolutionService"]],
  ["src/sync/conflict-store.js", ["createConflictStore"]],
  ["src/sync/document-sync-service.js", ["createDocumentSyncService"]],
  ["src/sync/sync-engine.js", ["createSyncEngine"]],
  ["src/sync/sync-executor.js", ["createSyncExecutor"]],
  ["src/sync/sync-planner.js", ["createSyncPlanner"]],
  ["src/sync/sync-store.js", ["createSyncStore"]],
  ["src/zotero/credential-store.js", ["createCredentialStore"]],
  ["src/zotero/zotero-annotations.js", ["createZoteroAnnotations"]],
  ["src/zotero/pdf-reader.js", ["createPdfReader"]],
  ["src/zotero/collection-mapper.js", ["createCollectionMapper"]],
  ["src/zotero/document-tracker.js", ["createDocumentTracker"]],
  ["src/zotero/pdf-export.js", ["createPdfExport"]],
  ["src/ui/conflict-dialog.js", ["createConflictDialog"]],
  ["src/ui/notification-manager.js", ["createNotificationManager"]],
  ["src/ui/prefs-panel.js", ["createPrefsPanel"]],
  ["src/ui/context-menu.js", ["createContextMenu"]],
  ["src/application/plugin-controller.js", ["createPluginController"]],
  ["src/application/preference-service.js", ["createPreferenceService"]],
  ["src/application/sync-service.js", ["createSyncService"]],
]);

const esmPatterns = [
  /\bexport\s+(?:default|class|function|const|let|var|\{)/,
  /\bimport\s+.+\s+from\s+["']/,
];

function inertProxy() {
  return new Proxy(function () {}, {
    get: () => inertProxy(),
    apply: () => inertProxy(),
    construct: () => inertProxy(),
  });
}

function makeContext(registry) {
  const context = {
    console,
    TextEncoder,
    TextDecoder,
    URL,
    Uint8Array,
    ArrayBuffer,
    DataView,
    Blob,
    Map,
    Set,
    Date,
    Math,
    JSON,
    Number,
    String,
    RegExp,
    Error,
    Promise,
    Object,
    crypto: webcrypto,
    setTimeout,
    clearTimeout,
    Components: inertProxy(),
    ChromeUtils: {
      generateQI: () => function QueryInterface() { return this; },
    },
    Cc: inertProxy(),
    Ci: inertProxy(),
    Services: inertProxy(),
    Zotero: inertProxy(),
    IOUtils: inertProxy(),
    PathUtils: { join: path.join },
    zTrMModules: registry,
  };
  context.globalThis = context;
  context.window = context;
  return vm.createContext(context);
}

const registry = Object.create(null);
const errors = [];

if (modulePaths.length === 0) errors.push("No runtime modules were extracted from src/zTrM.js");
if (new Set(modulePaths).size !== modulePaths.length) errors.push("Duplicate runtime module paths found");

for (const modulePath of modulePaths) {
  const absolutePath = path.join(projectRoot, modulePath);
  if (!fs.existsSync(absolutePath)) {
    errors.push(`${modulePath}: file not found`);
    continue;
  }
  const source = fs.readFileSync(absolutePath, "utf8");
  if (esmPatterns.some(pattern => pattern.test(source))) {
    errors.push(`${modulePath}: ESM syntax is incompatible with loadSubScript`);
    continue;
  }
  const context = makeContext(registry);
  try {
    const script = new vm.Script(source, { filename: modulePath, displayErrors: true });
    script.runInContext(context, { timeout: 1000 });
  } catch (error) {
    errors.push(`${modulePath}: execution failed: ${error.stack || error.message}`);
    continue;
  }
  for (const factoryName of expectedFactories.get(modulePath) || []) {
    const factory = context[factoryName] || context.zTrMModules[factoryName];
    if (typeof factory !== "function") {
      errors.push(`${modulePath}: missing factory ${factoryName}`);
    } else {
      registry[factoryName] = factory;
    }
  }
}

for (const modulePath of expectedFactories.keys()) {
  if (!modulePaths.includes(modulePath)) {
    errors.push(`${modulePath}: expected factory module is not loaded by src/zTrM.js`);
  }
}

// Validate packaged chrome:// resource references used by executable source.
for (const relativePath of ["src/zTrM.js", ...modulePaths]) {
  const source = fs.readFileSync(path.join(projectRoot, relativePath), "utf8");
  for (const match of source.matchAll(/["']chrome:\/\/ztrm\/content\/([^"']+)["']/g)) {
    const resourcePath = path.join(projectRoot, "chrome/content", match[1]);
    if (!fs.existsSync(resourcePath)) {
      errors.push(`${relativePath}: missing chrome resource ${match[0].slice(1, -1)}`);
    }
  }
}

console.log(`[validate-runtime] ${modulePaths.length} module(s), ${Object.keys(registry).length} factory/factories`);
if (errors.length) {
  for (const error of errors) console.error(`[ERROR] ${error}`);
  process.exit(1);
}
console.log("[validate-runtime] PASSED");
