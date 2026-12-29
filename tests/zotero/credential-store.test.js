import { beforeEach, describe, expect, it, vi } from "vitest";
import createCredentialStore from "../../src/zotero/credential-store.js";

function makeLogin({
  hostname = "https://ztrm.invalid",
  httpRealm = "zTrM reMarkable credentials",
  username,
  password,
} = {}) {
  return {
    hostname,
    formSubmitURL: null,
    httpRealm,
    username,
    password,
    clone() {
      return makeLogin(this);
    },
  };
}

describe("credential store", () => {
  let logins;
  let loginManager;
  let logger;

  beforeEach(() => {
    logins = [
      makeLogin({ username: "cred_deviceId", password: "device-id" }),
      makeLogin({ username: "cred_deviceToken", password: "device-token" }),
      makeLogin({ username: "cred_userToken", password: "user-token" }),
      makeLogin({
        hostname: "https://example.com",
        httpRealm: null,
        username: undefined,
        password: "unrelated",
      }),
    ];

    loginManager = {
      getAllLogins: vi.fn(async () => logins),
      addLoginAsync: vi.fn(async login => {
        logins.push(login);
      }),
      modifyLoginAsync: vi.fn(async (oldLogin, updated) => {
        const index = logins.indexOf(oldLogin);
        if (index >= 0) logins[index] = updated;
      }),
      removeLoginAsync: vi.fn(async login => {
        logins = logins.filter(existing => existing !== login);
      }),
    };

    globalThis.Components = {
      classes: {
        "@mozilla.org/login-manager;1": {
          getService: vi.fn(() => loginManager),
        },
        "@mozilla.org/login-manager/loginInfo;1": {
          createInstance: vi.fn(() => ({
            init(hostname, formSubmitURL, httpRealm, username, password) {
              Object.assign(this, {
                hostname,
                formSubmitURL,
                httpRealm,
                username,
                password,
              });
            },
          })),
        },
      },
      interfaces: {
        nsILoginManager: {},
        nsILoginInfo: {},
      },
    };

    logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
  });

  it("awaits the Promise-based login manager and reports truthful auth state", async () => {
    const store = createCredentialStore(logger);
    await store.init();

    await expect(store.hasDeviceCredentials()).resolves.toBe(true);
    await expect(store.hasUserToken()).resolves.toBe(true);
    await expect(store.isAuthenticated()).resolves.toBe(true);
    expect(loginManager.getAllLogins).toHaveBeenCalledTimes(1);
  });

  it("ignores unrelated and malformed login records", async () => {
    const store = createCredentialStore(logger);
    await store.init();

    await expect(store.getSummary()).resolves.toEqual({
      hasDeviceCredentials: true,
      hasUserToken: true,
      isAuthenticated: true,
      credentialCount: 3,
    });
  });

  it("uses asynchronous add, modify, and remove APIs", async () => {
    const store = createCredentialStore(logger);
    await store.init();

    await store.set("registeredAt", "2026-07-23");
    expect(loginManager.addLoginAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        hostname: "https://ztrm.invalid",
        httpRealm: "zTrM reMarkable credentials",
        username: "cred_registeredAt",
      })
    );

    await store.set("userToken", "updated-token");
    expect(loginManager.modifyLoginAsync).toHaveBeenCalled();
    await expect(store.get("userToken")).resolves.toBe("updated-token");

    await store.remove("userToken");
    expect(loginManager.removeLoginAsync).toHaveBeenCalled();
    await expect(store.hasUserToken()).resolves.toBe(false);
  });

  it("surfaces login-manager mutation failures without changing the cache", async () => {
    const store = createCredentialStore(logger);
    await store.init();
    loginManager.modifyLoginAsync.mockRejectedValueOnce(new Error("keychain locked"));

    await expect(store.set("userToken", "new-token")).rejects.toThrow(
      "keychain locked"
    );
    await expect(store.get("userToken")).resolves.toBe("user-token");
  });
});
