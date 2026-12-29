import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";

const attachmentsSource = readFileSync(
  new URL("../../src/zotero/zotero-attachments.js", import.meta.url),
  "utf8"
);
const pdfReaderSource = readFileSync(
  new URL("../../src/zotero/pdf-reader.js", import.meta.url),
  "utf8"
);

function loadFactory(source, globals) {
  const context = {
    ArrayBuffer,
    Components: {
      classes: {},
      interfaces: {},
    },
    JSON,
    module: { exports: {} },
    TextDecoder,
    TextEncoder,
    Uint8Array,
    console,
    crypto: webcrypto,
    ...globals,
  };
  context.globalThis = context;
  context.zTrMModules = Object.create(null);
  vm.createContext(context);
  new vm.Script(source).runInContext(context);
  return context.module.exports;
}

function createLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

describe("Zotero host adapter async contracts", () => {
  it("awaits IOUtils.exists and IOUtils.stat during PDF discovery", async () => {
    const existingPath = "/tmp/existing.pdf";
    const missingPath = "/tmp/missing.pdf";
    const existing = {
      key: "ATT-1",
      libraryID: 1,
      attachmentContentType: "application/pdf",
      attachmentFilename: "existing.pdf",
      attachmentLinkMode: 0,
      parentItem: { key: "ITEM-1" },
      isAttachment: () => true,
      isPDFAttachment: () => true,
      getFilePath: () => existingPath,
      getTitle: () => "Existing",
    };
    const missing = {
      ...existing,
      key: "ATT-2",
      attachmentFilename: "missing.pdf",
      getFilePath: () => missingPath,
    };
    const ioUtils = {
      exists: vi.fn(async path => path === existingPath),
      stat: vi.fn(async () => ({ size: 321 })),
    };
    const zotero = {
      Attachments: {
        LINK_MODE_LINKED_FILE: 1,
        LINK_MODE_IMPORTED_FILE: 0,
      },
      Items: {
        get: vi.fn(id => id === 1 ? existing : missing),
      },
    };
    const logger = createLogger();
    const modules = loadFactory(attachmentsSource, { IOUtils: ioUtils, Zotero: zotero });
    const adapter = modules(logger);

    const result = await adapter.listEligiblePdfs({
      isRegularItem: true,
      getAttachments: () => [1, 2],
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual(expect.objectContaining({
      key: "ATT-1",
      filePath: existingPath,
      fileSize: 321,
    }));
    expect(ioUtils.exists).toHaveBeenCalledWith(existingPath);
    expect(ioUtils.exists).toHaveBeenCalledWith(missingPath);
    expect(ioUtils.stat).toHaveBeenCalledWith(existingPath);
  });

  it("awaits IOUtils.read when extracting PDF metadata", async () => {
    const ioUtils = {
      read: vi.fn(async () => new TextEncoder().encode(
        "%PDF-1.7 /Title (Test title) /Author (Test author)"
      )),
    };
    const logger = createLogger();
    const modules = loadFactory(pdfReaderSource, { IOUtils: ioUtils });
    const reader = modules(logger);

    await expect(reader.getPdfMetadata("/tmp/document.pdf")).resolves.toEqual({
      version: "%PDF-",
      title: "Test title",
      author: "Test author",
    });
    expect(ioUtils.read).toHaveBeenCalledWith("/tmp/document.pdf");
  });
});
