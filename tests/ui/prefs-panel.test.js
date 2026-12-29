import { beforeEach, describe, expect, it, vi } from "vitest";
import createPrefsPanel from "../../src/ui/prefs-panel.js";

class MockElement {
  constructor(id) {
    this.id = id;
    this.value = "";
    this.label = "";
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.attributes = new Map();
    this.listeners = new Map();
    this.focus = vi.fn();
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === "value") this.value = String(value);
    if (name === "label") this.label = String(value);
  }

  getAttribute(name) {
    return this.attributes.get(name) || "";
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  addEventListener(type, listener) {
    this.listeners.set(type, listener);
  }

  removeEventListener(type, listener) {
    if (this.listeners.get(type) === listener) this.listeners.delete(type);
  }

  async dispatch(type, event = {}) {
    return await this.listeners.get(type)?.(event);
  }
}

function createDocument() {
  const ids = [
    "ztrm-otp-input",
    "ztrm-open-code-page",
    "ztrm-register-btn",
    "ztrm-unregister-btn",
    "ztrm-sync-btn",
    "ztrm-root-folder",
    "ztrm-conflict-policy",
    "ztrm-auth-status",
    "ztrm-auth-indicator",
    "ztrm-prefs-connected-view",
    "ztrm-prefs-disconnected-view",
    "ztrm-auth-message",
    "ztrm-sync-status",
  ];
  const elements = new Map(ids.map(id => [id, new MockElement(id)]));
  return {
    elements,
    defaultView: { open: vi.fn() },
    getElementById: id => elements.get(id) || null,
  };
}

describe("preferences pane", () => {
  let panel;
  let doc;
  let authenticated;
  let auth;
  let syncService;
  let prefs;

  beforeEach(() => {
    authenticated = false;
    auth = {
      isAuthenticated: vi.fn(async () => authenticated),
      getRegistrationUrl: vi.fn(() =>
        "https://my.remarkable.com/device/desktop/connect"
      ),
      registerDevice: vi.fn(async () => {
        authenticated = true;
      }),
      logout: vi.fn(async () => {
        authenticated = false;
      }),
    };
    syncService = {
      sync: vi.fn(async () => ({ success: [{}], failed: [] })),
    };
    prefs = new Map([
      ["extensions.ztrm.rmRootFolder", "/Zotero"],
      ["extensions.ztrm.defaultResolutionPolicy", "ask"],
    ]);
    globalThis.Zotero = {
      zTrM: { auth, syncService, pluginController: {} },
      Prefs: {
        get: vi.fn(key => prefs.get(key)),
        set: vi.fn((key, value) => prefs.set(key, value)),
      },
      launchURL: vi.fn(),
      confirm: vi.fn(() => true),
    };
    panel = createPrefsPanel();
    panel._initialized = false;
    panel._auth = null;
    panel._syncService = null;
    panel._pluginController = null;
    doc = createDocument();
  });

  it("shows an editable one-time-code flow while disconnected", async () => {
    panel.load(doc, "ztrm");
    await vi.waitFor(() => {
      expect(doc.elements.get("ztrm-auth-status").value).toBe("\u00A0Disconnected");
    });

    expect(doc.elements.get("ztrm-prefs-disconnected-view").hidden).toBe(false);
    expect(doc.elements.get("ztrm-prefs-connected-view").hidden).toBe(true);
    expect(doc.elements.get("ztrm-otp-input").focus).toHaveBeenCalled();
  });

  it("sanitizes the code and connects with Enter", async () => {
    panel.load(doc, "ztrm");
    const input = doc.elements.get("ztrm-otp-input");
    input.value = "ab-12 cd34!";
    await input.dispatch("input");

    expect(input.value).toBe("ab12cd34");
    await input.dispatch("keydown", {
      key: "Enter",
      preventDefault: vi.fn(),
    });

    expect(auth.registerDevice).toHaveBeenCalledWith("ab12cd34");
    expect(input.value).toBe("");
    expect(doc.elements.get("ztrm-auth-status").value).toBe("\u00A0Connected");
    expect(doc.elements.get("ztrm-prefs-connected-view").hidden).toBe(false);
    expect(doc.elements.get("ztrm-prefs-disconnected-view").hidden).toBe(true);
    expect(doc.elements.get("ztrm-auth-message").textContent)
      .toBe("Connected to reMarkable Cloud.");
  });

  it("keeps invalid codes editable and displays an inline error", async () => {
    panel.load(doc, "ztrm");
    const input = doc.elements.get("ztrm-otp-input");
    input.value = "short";

    await doc.elements.get("ztrm-register-btn").dispatch("command");

    expect(auth.registerDevice).not.toHaveBeenCalled();
    expect(input.focus).toHaveBeenCalled();
    expect(doc.elements.get("ztrm-auth-message")).toMatchObject({
      hidden: false,
      textContent: "Enter the complete 8-character one-time access code.",
    });
    expect(doc.elements.get("ztrm-auth-message").getAttribute("data-state"))
      .toBe("error");
  });

  it("opens the current registration URL through Zotero", async () => {
    panel.load(doc, "ztrm");
    await doc.elements.get("ztrm-open-code-page").dispatch("command");

    expect(Zotero.launchURL).toHaveBeenCalledWith(
      "https://my.remarkable.com/device/desktop/connect"
    );
  });

  it("normalizes the root path and saves the selected conflict policy", async () => {
    panel.load(doc, "ztrm");
    const root = doc.elements.get("ztrm-root-folder");
    root.value = " Research//Papers/ ";
    await root.dispatch("change");

    const policy = doc.elements.get("ztrm-conflict-policy");
    policy.value = "keep_rm";
    await policy.dispatch("command");

    expect(Zotero.Prefs.set).toHaveBeenCalledWith(
      "extensions.ztrm.rmRootFolder",
      "/Research/Papers",
      true
    );
    expect(Zotero.Prefs.set).toHaveBeenCalledWith(
      "extensions.ztrm.defaultResolutionPolicy",
      "keep_rm",
      true
    );
  });
});
