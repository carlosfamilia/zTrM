import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import createRmClient from "../../src/remarkable/rm-client.js";

function bytes(value) {
  return Array.from(new TextEncoder().encode(value));
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function installHttpHarness(routes) {
  const requests = [];

  function nextResponse(url) {
    const queue = routes.get(url);
    if (queue?.length) return queue.shift();
    const fallback = routes.get("__fallback__");
    if (fallback) return typeof fallback === "function" ? fallback(url) : fallback;
    throw new Error(`Unexpected request: ${url}`);
  }

  globalThis.ChromeUtils = {
    generateQI: vi.fn(() => function QueryInterface() { return this; }),
  };
  globalThis.Cc = {};
  globalThis.Ci = {};
  globalThis.Components = {
    results: {
      NS_OK: 0,
      NS_ERROR_ABORT: 1,
    },
    isSuccessCode: code => code === 0,
    interfaces: {
      nsIIOService: {},
      nsIHttpChannel: {},
      nsIBinaryInputStream: {},
      nsIArrayInputStream: {},
      nsIStringInputStream: {},
    },
    classes: {
      "@mozilla.org/network/io-service;1": {
        getService: () => ({
          newURI: url => ({ spec: url }),
        }),
      },
      "@mozilla.org/network/http-channel;1": {
        createInstance: () => {
          const request = {
            headers: {},
            requestMethod: null,
            URI: null,
          };
          const channel = {
            responseStatus: 0,
            init(uri) {
              request.URI = uri;
              this.URI = uri;
            },
            setRequestHeader(name, value) {
              request.headers[name] = value;
            },
            setRequestBody: vi.fn(),
            QueryInterface() {
              return this;
            },
            getResponseHeader(name) {
              if (name !== "Location" || !this._response.location) {
                throw new Error("header unavailable");
              }
              return this._response.location;
            },
            asyncOpen(listener) {
              const response = nextResponse(request.URI.spec);
              this._response = response;
              this.responseStatus = response.status;
              requests.push({
                url: request.URI.spec,
                method: this.requestMethod,
                headers: { ...request.headers },
              });
              listener.onStartRequest(this);
              const body = typeof response.body === "string"
                ? bytes(response.body)
                : Array.from(response.body || []);
              if (body.length) {
                listener.onDataAvailable(this, { bytes: body }, 0, body.length);
              }
              listener.onStopRequest(this, response.transportStatus ?? 0);
            },
          };
          Object.defineProperty(channel, "requestMethod", {
            get: () => request.requestMethod,
            set: value => {
              request.requestMethod = value;
            },
          });
          return channel;
        },
      },
      "@mozilla.org/binaryinputstream;1": {
        createInstance: () => ({
          setInputStream(stream) {
            this.stream = stream;
          },
          readByteArray(count) {
            return this.stream.bytes.slice(0, count);
          },
        }),
      },
      "@mozilla.org/io/array-input-stream;1": {
        createInstance: () => ({ init: vi.fn() }),
      },
      "@mozilla.org/io/string-input-stream;1": {
        createInstance: () => ({ data: "" }),
      },
    },
  };

  vi.stubGlobal("fetch", vi.fn(async (input, options = {}) => {
    const url = typeof input === "string" ? input : input.url;
    const response = nextResponse(url);
    const requestHeaders = options.headers instanceof Headers
      ? Object.fromEntries(options.headers.entries())
      : { ...(options.headers || {}) };
    requests.push({
      url,
      method: options.method || "GET",
      headers: requestHeaders,
      body: options.body,
    });
    const body = typeof response.body === "string"
      ? new TextEncoder().encode(response.body)
      : new Uint8Array(response.body || []);
    return {
      status: response.status,
      headers: {
        get(name) {
          const lowerName = name.toLowerCase();
          if (lowerName === "location") return response.location || null;
          if (lowerName === "content-length") {
            return response.contentLength ? String(response.contentLength) : null;
          }
          return null;
        },
      },
      async arrayBuffer() {
        response.arrayBufferCalled?.();
        return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
      },
    };
  }));

  return requests;
}

describe("rm-client HTTP boundary", () => {
  let logger;
  let rmAuth;

  beforeEach(() => {
    globalThis.RM_SYNC_BASE_URL = "https://internal.cloud.remarkable.com";
    globalThis.RM_SYNC_V4_ROOT = "/sync/v4/root";
    globalThis.RM_SYNC_V3_FILES = "/sync/v3/files";
    globalThis.RM_SYNC_V3_ROOT_PUT = "/sync/v3/root";
    logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    rmAuth = {
      ensureAuth: vi.fn().mockResolvedValue("user-token"),
      refreshUserToken: vi.fn().mockResolvedValue("refreshed-token"),
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loads a root index through the authenticated central HTTP path", async () => {
    const hash = "a".repeat(64);
    const routes = new Map([
      [
        "https://internal.cloud.remarkable.com/sync/v4/root",
        [{ status: 200, body: JSON.stringify({ hash: "root-hash", generation: 7 }) }],
      ],
      [
        "https://internal.cloud.remarkable.com/sync/v3/files/root-hash",
        [{ status: 200, body: `3\n${hash}:80000000:doc-1:1:100\n` }],
      ],
    ]);
    const requests = installHttpHarness(routes);
    const client = createRmClient(logger);
    client.init({ logger, rmAuth });

    const root = await client.getRootEntryMap();

    expect(root.generation).toBe(7);
    expect(root.entryById.get("doc-1")).toEqual(
      expect.objectContaining({ id: "doc-1", hash })
    );
    expect(requests).toHaveLength(2);
    expect(requests.every(request =>
      request.headers.Authorization === "Bearer user-token"
    )).toBe(true);
    expect(requests[0].headers["rm-filename"]).toBeUndefined();
    expect(requests[1].headers["rm-filename"]).toBe("root.docSchema");
  });

  it("serializes and content-addresses folder indexes using the detected root schema", async () => {
    for (const schema of ["3", "4"]) {
      const rootHash = `root-hash-${schema}`;
      const rootUrl = "https://internal.cloud.remarkable.com/sync/v4/root";
      const rootBlobUrl = `https://internal.cloud.remarkable.com/sync/v3/files/${rootHash}`;
      const rootBody = schema === "4" ? "4\n0:.:0:0\n" : "3\n";
      const routes = new Map([
        [
          rootUrl,
          [{ status: 200, body: JSON.stringify({ hash: rootHash, generation: 4 }) }],
        ],
        [rootBlobUrl, [{ status: 200, body: rootBody }]],
        ["__fallback__", { status: 200, body: "{}" }],
      ]);
      const requests = installHttpHarness(routes);
      const client = createRmClient(logger);
      client.init({ logger, rmAuth });

      await client.createFolder("", `Folder ${schema}`);

      const folderIndexUpload = requests.find(request =>
        request.method === "PUT" &&
        request.headers["rm-filename"]?.endsWith(".docSchema") &&
        request.headers["rm-filename"] !== "root.docSchema"
      );
      const rootUpload = requests.find(request =>
        request.method === "PUT" && request.headers["rm-filename"] === "root.docSchema"
      );
      expect(folderIndexUpload).toBeDefined();
      expect(rootUpload).toBeDefined();

      const folderIndexBytes = new Uint8Array(folderIndexUpload.body);
      const folderIndexHash = sha256(folderIndexBytes);
      expect(folderIndexUpload.url.endsWith(`/${folderIndexHash}`)).toBe(true);
      const uploadedFolderIndex = new TextDecoder().decode(folderIndexBytes);
      expect(uploadedFolderIndex.startsWith(`${schema}\n`)).toBe(true);

      const uploadedRoot = new TextDecoder().decode(new Uint8Array(rootUpload.body));
      expect(uploadedRoot.startsWith(`${schema}\n`)).toBe(true);
      expect(uploadedRoot).toContain(folderIndexHash);
      if (schema === "4") {
        expect(uploadedFolderIndex).toMatch(/^4\n0:[^:]+:2:/);
        expect(uploadedRoot).toContain("\n0:.:1:");
      } else {
        expect(uploadedFolderIndex).not.toContain("0:.");
        expect(uploadedRoot).not.toContain("0:.");
      }
    }
  });

  it("preserves schema-4 content addressing for delete, restore, and rename mutations", async () => {
    const rootUrl = "https://internal.cloud.remarkable.com/sync/v4/root";
    const rootHash = "root-hash";
    const itemHash = "item-hash";
    const metadataHash = "metadata-hash";
    const rootBlobUrl = `https://internal.cloud.remarkable.com/sync/v3/files/${rootHash}`;
    const itemBlobUrl = `https://internal.cloud.remarkable.com/sync/v3/files/${itemHash}`;
    const metadataBlobUrl = `https://internal.cloud.remarkable.com/sync/v3/files/${metadataHash}`;
    const rootBody = `4\n0:.:1:100\n${itemHash}:0:doc-1:1:100\n`;
    const itemBody = `4\n0:doc-1:1:100\n${metadataHash}:0:doc-1.metadata:0:100\n`;

    const cases = [
      {
        name: "delete",
        metadata: { visibleName: "Original", parent: "", deleted: false, version: 1 },
        execute: client => client.softDeleteItem("doc-1"),
      },
      {
        name: "restore",
        metadata: { visibleName: "Original", parent: "trash", deleted: false, version: 1 },
        execute: client => client.restoreItem("doc-1", ""),
      },
      {
        name: "rename",
        metadata: { visibleName: "Original", parent: "", deleted: false, version: 1 },
        execute: client => client.renameItem("doc-1", "Renamed"),
      },
    ];

    for (const testCase of cases) {
      const routes = new Map([
        [rootUrl, [{ status: 200, body: JSON.stringify({ hash: rootHash, generation: 4 }) }]],
        [rootBlobUrl, [{ status: 200, body: rootBody }]],
        [itemBlobUrl, [{ status: 200, body: itemBody }]],
        [metadataBlobUrl, [{ status: 200, body: JSON.stringify(testCase.metadata) }]],
        ["__fallback__", { status: 200, body: "{}" }],
      ]);
      const requests = installHttpHarness(routes);
      const client = createRmClient(logger);
      client.init({ logger, rmAuth });

      await testCase.execute(client);

      const itemIndexUpload = requests.find(request =>
        request.method === "PUT" && request.headers["rm-filename"] === "doc-1.docSchema"
      );
      const rootUpload = requests.find(request =>
        request.method === "PUT" && request.headers["rm-filename"] === "root.docSchema"
      );
      expect(itemIndexUpload, testCase.name).toBeDefined();
      expect(rootUpload, testCase.name).toBeDefined();

      const itemIndexBytes = new Uint8Array(itemIndexUpload.body);
      const itemIndexHash = sha256(itemIndexBytes);
      const itemIndexText = new TextDecoder().decode(itemIndexBytes);
      const rootText = new TextDecoder().decode(new Uint8Array(rootUpload.body));
      expect(itemIndexUpload.url.endsWith(`/${itemIndexHash}`), testCase.name).toBe(true);
      expect(itemIndexText).toMatch(/^4\n0:doc-1:1:/);
      expect(rootText).toContain(itemIndexHash);
    }
  });

  it("content-addresses schema-4 upload and annotation indexes", async () => {
    const rootUrl = "https://internal.cloud.remarkable.com/sync/v4/root";
    const rootHash = "root-hash";
    const rootBlobUrl = `https://internal.cloud.remarkable.com/sync/v3/files/${rootHash}`;

    const uploadRoutes = new Map([
      [rootUrl, [{ status: 200, body: JSON.stringify({ hash: rootHash, generation: 4 }) }]],
      [rootBlobUrl, [{ status: 200, body: "4\n0:.:0:0\n" }]],
      ["__fallback__", { status: 200, body: "{}" }],
    ]);
    const uploadRequests = installHttpHarness(uploadRoutes);
    const uploadClient = createRmClient(logger);
    uploadClient.init({ logger, rmAuth });
    await uploadClient.uploadPdf("", "test.pdf", new TextEncoder().encode("%PDF- test"));

    const uploadedDocumentIndex = uploadRequests.find(request =>
      request.method === "PUT" &&
      request.headers["rm-filename"]?.endsWith(".docSchema") &&
      request.headers["rm-filename"] !== "root.docSchema"
    );
    expect(uploadedDocumentIndex).toBeDefined();
    const uploadedDocumentIndexBytes = new Uint8Array(uploadedDocumentIndex.body);
    expect(uploadedDocumentIndex.url.endsWith(`/${sha256(uploadedDocumentIndexBytes)}`)).toBe(true);
    expect(new TextDecoder().decode(uploadedDocumentIndexBytes)).toMatch(/^4\n0:[^:]+:4:/);

    const itemHash = "item-hash";
    const metadataHash = "metadata-hash";
    const annotationRoutes = new Map([
      [rootUrl, [{ status: 200, body: JSON.stringify({ hash: rootHash, generation: 4 }) }]],
      [rootBlobUrl, [{ status: 200, body: `4\n0:.:1:100\n${itemHash}:0:doc-1:1:100\n` }]],
      [
        `https://internal.cloud.remarkable.com/sync/v3/files/${itemHash}`,
        [{ status: 200, body: `4\n0:doc-1:1:100\n${metadataHash}:0:doc-1.metadata:0:100\n` }],
      ],
      [
        `https://internal.cloud.remarkable.com/sync/v3/files/${metadataHash}`,
        [{ status: 200, body: JSON.stringify({ visibleName: "test.pdf", parent: "", version: 1 }) }],
      ],
      ["__fallback__", { status: 200, body: "{}" }],
    ]);
    const annotationRequests = installHttpHarness(annotationRoutes);
    const annotationClient = createRmClient(logger);
    annotationClient.init({ logger, rmAuth });
    await annotationClient.updateDocumentRmLayers("doc-1", [{
      entryId: "doc-1/page-1.rm",
      bytes: new Uint8Array([1, 2, 3]),
    }]);

    const annotationIndex = annotationRequests.find(request =>
      request.method === "PUT" && request.headers["rm-filename"] === "doc-1.docSchema"
    );
    expect(annotationIndex).toBeDefined();
    const annotationIndexBytes = new Uint8Array(annotationIndex.body);
    expect(annotationIndex.url.endsWith(`/${sha256(annotationIndexBytes)}`)).toBe(true);
    expect(new TextDecoder().decode(annotationIndexBytes)).toMatch(/^4\n0:doc-1:2:/);
  });

  it("rejects non-2xx responses even when transport succeeds", async () => {
    const routes = new Map([
      [
        "https://internal.cloud.remarkable.com/sync/v4/root",
        [{ status: 503, body: "temporarily unavailable" }],
      ],
    ]);
    installHttpHarness(routes);
    const client = createRmClient(logger);
    client.init({ logger, rmAuth });

    await expect(client.getRootEntryMap()).rejects.toThrow("503");
  });

  it("rejects an oversized declared response before buffering its body", async () => {
    const arrayBufferCalled = vi.fn();
    const routes = new Map([
      [
        "https://internal.cloud.remarkable.com/sync/v4/root",
        [{
          status: 200,
          contentLength: 100 * 1024 * 1024 + 1,
          arrayBufferCalled,
          body: "{}",
        }],
      ],
    ]);
    installHttpHarness(routes);
    const client = createRmClient(logger);
    client.init({ logger, rmAuth });

    await expect(client.getRootEntryMap()).rejects.toThrow("Response exceeds");
    expect(arrayBufferCalled).not.toHaveBeenCalled();
  });

  it("preserves rm-filename when retrying a blob GET after 401", async () => {
    const hash = "b".repeat(64);
    const routes = new Map([
      [
        "https://internal.cloud.remarkable.com/sync/v4/root",
        [{ status: 200, body: JSON.stringify({ hash: "root-hash", generation: 1 }) }],
      ],
      [
        "https://internal.cloud.remarkable.com/sync/v3/files/root-hash",
        [
          { status: 401, body: "expired" },
          { status: 200, body: `3\n${hash}:80000000:doc-1:1:100\n` },
        ],
      ],
    ]);
    const requests = installHttpHarness(routes);
    const client = createRmClient(logger);
    client.init({ logger, rmAuth });

    await client.getRootEntryMap();

    expect(requests[1].headers["rm-filename"]).toBe("root.docSchema");
    expect(requests[2].headers["rm-filename"]).toBe("root.docSchema");
    expect(requests[2].headers.Authorization).toBe("Bearer refreshed-token");
  });

  it("follows allowlisted storage redirects without forwarding authorization", async () => {
    const storageUrl = "https://storage.googleapis.com/signed/root";
    const routes = new Map([
      [
        "https://internal.cloud.remarkable.com/sync/v4/root",
        [{ status: 302, location: storageUrl }],
      ],
      [
        storageUrl,
        [{ status: 200, body: JSON.stringify({ hash: "root-hash", generation: 1 }) }],
      ],
      [
        "https://internal.cloud.remarkable.com/sync/v3/files/root-hash",
        [{ status: 200, body: "3\n" }],
      ],
    ]);
    const requests = installHttpHarness(routes);
    const client = createRmClient(logger);
    client.init({ logger, rmAuth });

    await client.getRootEntryMap();

    expect(requests[0].headers.Authorization).toBe("Bearer user-token");
    expect(requests[1].headers.Authorization).toBeUndefined();
    expect(requests[2].headers.Authorization).toBe("Bearer user-token");
  });

  it("strips rm-filename when a blob GET follows a storage redirect", async () => {
    const storageUrl = "https://storage.googleapis.com/signed/blob";
    const hash = "c".repeat(64);
    const routes = new Map([
      [
        "https://internal.cloud.remarkable.com/sync/v4/root",
        [{ status: 200, body: JSON.stringify({ hash: "root-hash", generation: 1 }) }],
      ],
      [
        "https://internal.cloud.remarkable.com/sync/v3/files/root-hash",
        [{ status: 302, location: storageUrl }],
      ],
      [storageUrl, [{ status: 200, body: `3\n${hash}:80000000:doc-1:1:100\n` }]],
    ]);
    const requests = installHttpHarness(routes);
    const client = createRmClient(logger);
    client.init({ logger, rmAuth });

    await client.getRootEntryMap();

    expect(requests[1].headers["rm-filename"]).toBe("root.docSchema");
    expect(requests[2].headers["rm-filename"]).toBeUndefined();
    expect(requests[2].headers.Authorization).toBeUndefined();
  });

  it("rejects redirects to unknown hosts", async () => {
    const routes = new Map([
      [
        "https://internal.cloud.remarkable.com/sync/v4/root",
        [{ status: 302, location: "https://attacker.example/steal" }],
      ],
    ]);
    installHttpHarness(routes);
    const client = createRmClient(logger);
    client.init({ logger, rmAuth });

    await expect(client.getRootEntryMap()).rejects.toThrow(
      "Redirect rejected by policy"
    );
  });

  it("fails closed when an expected RM annotation layer cannot be downloaded", async () => {
    const itemHash = "d".repeat(64);
    const pdfHash = "e".repeat(64);
    const rmHash = "f".repeat(64);
    const layerId = "doc-1/page1.rm";
    const routes = new Map([
      [
        "https://internal.cloud.remarkable.com/sync/v4/root",
        [{ status: 200, body: JSON.stringify({ hash: "root-hash", generation: 1 }) }],
      ],
      [
        "https://internal.cloud.remarkable.com/sync/v3/files/root-hash",
        [{ status: 200, body: `3\n${itemHash}:80000000:doc-1:2:200\n` }],
      ],
      [
        `https://internal.cloud.remarkable.com/sync/v3/files/${itemHash}`,
        [{
          status: 200,
          body: `3\n${pdfHash}:0:doc-1.pdf:0:5\n${rmHash}:0:${layerId}:0:3\n`,
        }],
      ],
      [
        `https://internal.cloud.remarkable.com/sync/v3/files/${pdfHash}`,
        [{ status: 200, body: "%PDF-" }],
      ],
      [
        `https://internal.cloud.remarkable.com/sync/v3/files/${rmHash}`,
        [{ status: 503, body: "temporarily unavailable" }],
      ],
    ]);
    installHttpHarness(routes);
    const client = createRmClient(logger);
    client.init({ logger, rmAuth });

    await expect(client.downloadDocumentPackage("doc-1")).rejects.toThrow(
      `Failed fetching RM layer ${layerId}`
    );
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining(`Failed fetching RM layer ${layerId}`)
    );
  });

  it("uses the central HTTP path for auth requests without injecting or refreshing tokens", async () => {
    const authUrl = "https://my.remarkable.com/token/json/2/device/new";
    const routes = new Map([
      [authUrl, [{ status: 201, body: JSON.stringify({ deviceToken: "device-token" }) }]],
    ]);
    const requests = installHttpHarness(routes);
    const client = createRmClient(logger);
    client.init({ logger, rmAuth });

    const response = await client.requestAuth("POST", authUrl, {
      body: JSON.stringify({ code: "pairing-code" }),
      headers: { "content-type": "application/json" },
    });

    expect(response.status).toBe(201);
    expect(response.ok).toBe(true);
    expect(await response.text()).toBe(JSON.stringify({ deviceToken: "device-token" }));
    expect(rmAuth.ensureAuth).not.toHaveBeenCalled();
    expect(rmAuth.refreshUserToken).not.toHaveBeenCalled();
    expect(requests[0]).toMatchObject({
      url: authUrl,
      method: "POST",
      body: JSON.stringify({ code: "pairing-code" }),
    });
    expect(requests[0].headers.Authorization).toBeUndefined();
  });

  it("exposes the configured API base URL", () => {
    const client = createRmClient(logger);
    client.init({ logger, rmAuth });

    expect(client.getApiBase()).toBe("https://internal.cloud.remarkable.com");
  });

});
