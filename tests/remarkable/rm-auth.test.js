import { beforeEach, describe, expect, it, vi } from "vitest";
import createRmAuth from "../../src/remarkable/rm-auth.js";

class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = "AuthError";
  }
}

describe("rm-auth credential contract", () => {
  let logger;
  let credentialStore;

  beforeEach(() => {
    globalThis.RM_DEVICE_TOKEN_URLS = [];
    globalThis.RM_USER_TOKEN_URLS = [];
    globalThis.RM_DEVICE_CONNECT_URL =
      "https://my.remarkable.com/device/desktop/connect";
    globalThis.RM_REGISTRATION_URL = globalThis.RM_DEVICE_CONNECT_URL;
    globalThis.AuthError = AuthError;
    globalThis.ApiChangedError = class ApiChangedError extends Error {};
    globalThis.NetworkError = class NetworkError extends Error {};
    globalThis.RmHttpError = class RmHttpError extends Error {};

    logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    credentialStore = {
      isAuthenticated: vi.fn().mockResolvedValue(true),
      hasDeviceCredentials: vi.fn().mockResolvedValue(true),
      get: vi.fn(async key => ({
        userToken: "user-token",
        deviceToken: "device-token",
      })[key] || null),
      set: vi.fn().mockResolvedValue(undefined),
      clearAll: vi.fn().mockResolvedValue(undefined),
      getSummary: vi.fn().mockResolvedValue({
        hasDeviceCredentials: true,
        hasUserToken: true,
        isAuthenticated: true,
      }),
    };
  });

  function create() {
    const auth = createRmAuth(logger);
    auth.init({ logger, credentialStore });
    return auth;
  }

  it("uses an existing user token without requiring registration", async () => {
    const auth = create();

    await expect(auth.ensureAuth()).resolves.toBe("user-token");
    await expect(auth.requiresRegistration()).resolves.toBe(false);
    await expect(auth.isAuthenticated()).resolves.toBe(true);
  });

  it("requires registration only when device credentials are missing", async () => {
    credentialStore.hasDeviceCredentials.mockResolvedValue(false);
    const auth = create();

    await expect(auth.requiresRegistration()).resolves.toBe(true);
  });

  it("rejects malformed pairing codes before making a network request", async () => {
    const auth = create();

    await expect(auth.registerDevice("123")).rejects.toThrow(
      "must be exactly 8 characters"
    );
  });

  it("uses the injected shared HTTP boundary for registration and token exchange", async () => {
    globalThis.RM_DEVICE_TOKEN_URLS = [
      "https://webapp-prod.cloud.remarkable.engineering/token/json/2/device/new",
    ];
    globalThis.RM_USER_TOKEN_URLS = [
      "https://webapp-prod.cloud.remarkable.engineering/token/json/2/user/new",
    ];
    const request = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "device-token",
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "user-token",
      });
    const auth = createRmAuth(logger);
    auth.init({ logger, credentialStore, request });

    await expect(auth.registerDevice("12345678")).resolves.toMatchObject({
      deviceToken: "device-token",
      userToken: "user-token",
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0]).toBe("POST");
    expect(request.mock.calls[1][0]).toBe("POST");
  });

  it("awaits credential removal during logout", async () => {
    const auth = create();
    const pending = {};
    pending.promise = new Promise(resolve => {
      pending.resolve = resolve;
    });
    credentialStore.clearAll.mockReturnValue(pending.promise);

    let completed = false;
    const logoutPromise = auth.logout().then(() => {
      completed = true;
    });
    await Promise.resolve();
    expect(completed).toBe(false);
    pending.resolve();
    await logoutPromise;
    expect(completed).toBe(true);
  });

  it("returns only the non-sensitive credential summary", async () => {
    const auth = create();

    await expect(auth.getSummary()).resolves.toEqual({
      hasDeviceCredentials: true,
      hasUserToken: true,
      isAuthenticated: true,
    });
  });
});
