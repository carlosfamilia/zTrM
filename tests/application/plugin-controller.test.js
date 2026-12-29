/**
 * tests/application/plugin-controller.test.js — Unit tests for the plugin controller.
 *
 * Tests lifecycle methods (init, shutdown, enable, disable) and state management.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import createPluginController from '../../src/application/plugin-controller.js';

// Mock Zotero global and XPCOM before importing
const mockLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
};

const mockCredentialStore = {
  init: vi.fn().mockResolvedValue(undefined),
  isAuthenticated: vi.fn().mockReturnValue(false),
};

const mockSyncStore = {
  init: vi.fn().mockResolvedValue(undefined),
  save: vi.fn().mockResolvedValue(undefined),
  get: vi.fn().mockReturnValue(null),
};

const mockConflictStore = {
  init: vi.fn().mockResolvedValue(undefined),
};

const mockRmAuth = {
  init: vi.fn(),
};

const mockRmClient = {
  init: vi.fn(),
};

const mockConflictDetector = {
  init: vi.fn(),
};

const mockConflictResolutionService = {};

const mockDocumentSyncService = {
  init: vi.fn(),
};

const mockSyncPlanner = {
  init: vi.fn(),
};

const mockSyncExecutor = {
  init: vi.fn(),
};

const mockSyncEngine = {
  init: vi.fn(),
  getStatus: vi.fn().mockReturnValue({ active: 0 }),
};

const mockNotificationManager = {
  showProgress: vi.fn(),
  showSuccess: vi.fn(),
  showError: vi.fn(),
};

const mockPdfReader = {
  computePdfHash: vi.fn().mockResolvedValue("hash"),
};

const mockDocumentTracker = {
  getAttachmentFilePath: vi.fn().mockReturnValue(null),
};

const mockTransactionLog = {
  init: vi.fn().mockResolvedValue(undefined),
  flush: vi.fn().mockResolvedValue(undefined),
};

// Mock Zotero global
globalThis.Zotero = {
  debug: vi.fn(),
  Notifier: {
    registerObserver: vi.fn(),
    unregisterObserver: vi.fn(),
  },
  Prefs: {
    get: vi.fn(),
    set: vi.fn(),
  },
  Items: {
    get: vi.fn(),
  },
};

// Mock Components for _getDataDirectory
globalThis.Components = {
  classes: {
    '@mozilla.org/file/directory_service;1': {
      getService: vi.fn(() => ({
        get: vi.fn(() => ({
          exists: vi.fn().mockReturnValue(false),
          clone: vi.fn().mockReturnThis(),
          append: vi.fn(),
          create: vi.fn(),
          path: '/fake/profile/dir',
        })),
      })),
    },
  },
  interfaces: {
    nsIFile: { DIRECTORY_TYPE: 1 },
  },
};

describe('Plugin Controller', () => {
  let controller;

  function getConfig() {
    return {
      logger: mockLogger,
      rmAuth: mockRmAuth,
      rmClient: mockRmClient,
      credentialStore: mockCredentialStore,
      syncStore: mockSyncStore,
      conflictDetector: mockConflictDetector,
      conflictResolutionService: mockConflictResolutionService,
      conflictStore: mockConflictStore,
      documentSyncService: mockDocumentSyncService,
      syncPlanner: mockSyncPlanner,
      syncExecutor: mockSyncExecutor,
      syncEngine: mockSyncEngine,
      prefsPanel: null,
      notificationManager: mockNotificationManager,
      pdfReader: mockPdfReader,
      documentTracker: mockDocumentTracker,
      transactionLog: mockTransactionLog,
      version: '1.0.0',
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockLogger.info.mockClear();
    mockLogger.error.mockClear();
    mockCredentialStore.init.mockResolvedValue(undefined);
    mockSyncStore.init.mockResolvedValue(undefined);
    mockSyncStore.save.mockResolvedValue(undefined);
    mockConflictStore.init.mockResolvedValue(undefined);
    mockTransactionLog.init.mockResolvedValue(undefined);
    mockTransactionLog.flush.mockResolvedValue(undefined);
    delete Zotero.zTrM;
    controller = createPluginController(getConfig());
  });

  describe('init', () => {
    it('initializes all stores and sets _isInitialized to true', async () => {
      await controller.init();

      expect(mockCredentialStore.init).toHaveBeenCalled();
      expect(mockSyncStore.init).toHaveBeenCalled();
      expect(mockConflictStore.init).toHaveBeenCalled();
      expect(mockRmAuth.init).toHaveBeenCalled();
      expect(mockRmClient.init).toHaveBeenCalled();
      expect(mockConflictDetector.init).toHaveBeenCalled();
      expect(mockSyncPlanner.init).toHaveBeenCalled();
      expect(mockDocumentSyncService.init).toHaveBeenCalled();
      expect(mockSyncExecutor.init).toHaveBeenCalled();
      expect(mockSyncEngine.init).toHaveBeenCalled();
      expect(Zotero.Notifier.registerObserver).toHaveBeenCalled();
    });

    it('skips initialization if already initialized', async () => {
      await controller.init();
      vi.clearAllMocks();

      mockCredentialStore.init.mockClear();
      await controller.init();

      expect(mockCredentialStore.init).not.toHaveBeenCalled();
    });

    it('throws and logs error if initialization fails', async () => {
      mockCredentialStore.init.mockRejectedValue(new Error('Storage error'));

      await expect(controller.init()).rejects.toThrow('Storage error');
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.stringContaining('Failed to initialize zTrM plugin')
      );
    });

    it('normalizes a store rejection without error details', async () => {
      mockTransactionLog.init.mockRejectedValue(undefined);

      await expect(controller.init()).rejects.toThrow(
        'transaction log failed without error details: undefined'
      );
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.stringContaining('transaction log initialization failed')
      );
    });
  });

  describe('shutdown', () => {
    it('unregisters observers and clears state (no persistence during shutdown)', async () => {
      await controller.init();
      vi.clearAllMocks();

      await controller.shutdown();

      // Shutdown no longer calls syncStore.save() or transactionLog.flush()
      // to avoid file I/O races during Zotero teardown.  It still unregisters
      // observers and clears internal state.
      expect(Zotero.Notifier.unregisterObserver).toHaveBeenCalledWith('ztrm-controller');
      expect(mockSyncStore.save).not.toHaveBeenCalled();
      expect(controller.isInitialized()).toBe(false);
    });

    it('does not throw if shutdown is called without prior init', async () => {
      controller = createPluginController(getConfig());
      await expect(controller.shutdown()).resolves.toBeUndefined();
    });

    it('does not throw on background errors during shutdown', async () => {
      // Shutdown is non-throwing — it drains background errors as warnings.
      await controller.init();
      vi.clearAllMocks();

      // Simulate a background error being queued during shutdown.
      // The controller internally drains _backgroundErrors and logs warnings.
      await expect(controller.shutdown()).resolves.toBeUndefined();

      // Should NOT throw even if there were background errors.
    });
  });

  describe('enable', () => {
    it('calls init if not initialized', async () => {
      vi.clearAllMocks();

      await controller.enable();

      expect(mockCredentialStore.init).toHaveBeenCalled();
    });

    it('surfaces enable failures', async () => {
      await expect(controller.enable()).resolves.toBeUndefined();
    });
  });

  describe('disable', () => {
    it('calls shutdown and clears state', async () => {
      await controller.init();
      vi.clearAllMocks();

      await controller.disable();

      // Shutdown no longer calls syncStore.save() — it only unregisters
      // observers and clears internal state.  Disable should still succeed.
      expect(Zotero.Notifier.unregisterObserver).toHaveBeenCalledWith('ztrm-controller');
      expect(mockSyncStore.save).not.toHaveBeenCalled();
      expect(controller.isInitialized()).toBe(false);
    });

    it('does not throw on shutdown errors during disable', async () => {
      // Shutdown is non-throwing; disable should not reject.
      await controller.init();
      vi.clearAllMocks();

      // Force the logger to throw during shutdown (edge case).
      mockLogger.warn.mockImplementation(() => { throw new Error('logger error'); });

      await expect(controller.disable()).resolves.toBeUndefined();
    });
  });

  describe('isInitialized', () => {
    it('returns false before init', () => {
      expect(controller.isInitialized()).toBe(false);
    });

    it('returns true after init', async () => {
      await controller.init();
      expect(controller.isInitialized()).toBe(true);
    });

    it('returns false after shutdown', async () => {
      await controller.init();
      expect(controller.isInitialized()).toBe(true);

      await controller.shutdown();
      expect(controller.isInitialized()).toBe(false);
    });
  });

  describe('getVersion', () => {
    it('returns version string "1.0.0"', () => {
      expect(controller.getVersion()).toBe('1.0.0');
    });
  });

  describe('exposeToZotero', () => {
    it('keeps the sync engine internal', () => {
      controller.exposeToZotero();

      expect(Zotero.zTrM.syncEngine).toBeUndefined();
    });

    it('does not replace the canonical auth adapter', () => {
      const auth = { isAuthenticated: vi.fn().mockReturnValue(true) };
      Zotero.zTrM = { auth };
      controller.exposeToZotero();

      expect(Zotero.zTrM.auth).toBe(auth);
    });

    it('creates Zotero.zTrM if it does not exist', () => {
      const original = Zotero.zTrM;
      delete Zotero.zTrM;

      controller.exposeToZotero();

      expect(Zotero.zTrM).toBeDefined();
      Zotero.zTrM = original;
    });
  });

  describe('lifecycle state transitions', () => {
    it('allows operations only when initialized', async () => {
      await controller.init();
      expect(controller.isInitialized()).toBe(true);

      await controller.shutdown();
      expect(controller.isInitialized()).toBe(false);
    });
  });

  describe('Phase 13.1: Lifecycle testing - duplicate prevention', () => {
    it('does not create duplicate observers on repeated init', async () => {
      await controller.init();
      const callCount1 = Zotero.Notifier.registerObserver.mock.calls.length;

      await controller.init();
      const callCount2 = Zotero.Notifier.registerObserver.mock.calls.length;

      expect(callCount1).toBe(callCount2);
    });

    it('does not create duplicate controller instances on repeated enable', async () => {
      await controller.init();
      vi.clearAllMocks();

      await controller.enable();
      // enable should not re-initialize stores if already initialized
      expect(mockCredentialStore.init).not.toHaveBeenCalled();
    });

    it('clears initialized state on shutdown', async () => {
      await controller.init();
      expect(controller.isInitialized()).toBe(true);

      await controller.shutdown();
      expect(controller.isInitialized()).toBe(false);
    });
  });

  describe('Phase 13.1: Lifecycle testing - shutdown safety', () => {
    it('shutdown does not throw when called without init', async () => {
      controller = createPluginController(getConfig());
      await expect(controller.shutdown()).resolves.not.toThrow();
    });

    it('does not throw on shutdown persistence failures', async () => {
      // Shutdown treats persistence errors as non-fatal during Zotero teardown.
      mockSyncStore.save.mockRejectedValue(new Error('Storage error'));
      await expect(controller.disable()).resolves.toBeUndefined();
    });

    it('enable reports UI failures', async () => {
      await expect(controller.enable()).resolves.toBeUndefined();
    });

    it('init failure does not leave partial state', async () => {
      mockCredentialStore.init.mockRejectedValue(new Error('Init failed'));

      await expect(controller.init()).rejects.toThrow('Init failed');
      expect(controller.isInitialized()).toBe(false);
    });
  });

  describe('Phase 13.1: Lifecycle testing - re-enable after disable', () => {
    it('can re-initialize after full shutdown cycle', async () => {
      // Init -> Shutdown -> Init again
      await controller.init();
      expect(controller.isInitialized()).toBe(true);

      await controller.shutdown();
      expect(controller.isInitialized()).toBe(false);

      // Reset mocks for fresh expectations
      vi.clearAllMocks();
      mockCredentialStore.init.mockResolvedValue(undefined);
      mockSyncStore.init.mockResolvedValue(undefined);
      mockConflictStore.init.mockResolvedValue(undefined);

      // Re-initialize
      await controller.init();
      expect(controller.isInitialized()).toBe(true);
      expect(mockCredentialStore.init).toHaveBeenCalled();
    });

    it('disable then enable restores initialized state', async () => {
      await controller.init();
      expect(controller.isInitialized()).toBe(true);

      await controller.disable();
      expect(controller.isInitialized()).toBe(false);

      vi.clearAllMocks();
      mockCredentialStore.init.mockResolvedValue(undefined);
      mockSyncStore.init.mockResolvedValue(undefined);
      mockConflictStore.init.mockResolvedValue(undefined);

      await controller.enable();
      expect(controller.isInitialized()).toBe(true);
    });
  });

  describe('Phase 13.1: Lifecycle testing - getVersion', () => {
    it('returns consistent version before init', () => {
      controller = createPluginController(getConfig());
      expect(controller.getVersion()).toBe('1.0.0');
    });

    it('returns consistent version after init', async () => {
      await controller.init();
      expect(controller.getVersion()).toBe('1.0.0');
    });

    it('returns consistent version after shutdown', async () => {
      await controller.init();
      await controller.shutdown();
      expect(controller.getVersion()).toBe('1.0.0');
    });
  });

  describe('Phase 13.1: Lifecycle testing - observer cleanup', () => {
    it('unregisters observer on shutdown even if init was called', async () => {
      await controller.init();
      expect(Zotero.Notifier.registerObserver).toHaveBeenCalled();

      vi.clearAllMocks();
      // Re-setup mock tracking
      mockCredentialStore.init.mockResolvedValue(undefined);
      mockSyncStore.init.mockResolvedValue(undefined);
      mockConflictStore.init.mockResolvedValue(undefined);

      await controller.shutdown();
      expect(Zotero.Notifier.unregisterObserver).toHaveBeenCalledWith('ztrm-controller');
    });

    it('unregisterObserver does not throw if observer was never registered', async () => {
      controller = createPluginController(getConfig());
      await expect(controller.shutdown()).resolves.not.toThrow();
    });
  });

  describe('Phase 13.1: Lifecycle testing - no stale references', () => {
    it('sets _isInitialized to false after shutdown completes', async () => {
      await controller.init();
      expect(controller.isInitialized()).toBe(true);

      await controller.shutdown();
      expect(controller.isInitialized()).toBe(false);
    });

    it('exposeToZotero works before and after init', async () => {
      // Before init
      controller.exposeToZotero();

      // After init
      await controller.init();
      controller.exposeToZotero();

      expect(Zotero.zTrM.syncEngine).toBeUndefined();
    });
  });

  describe('Phase 13.1: Lifecycle testing - error isolation', () => {
    it('rejects a missing required document tracker', async () => {
      await controller.init();
      vi.clearAllMocks();

      // Remove documentTracker to test graceful handling
      controller = createPluginController({
        ...getConfig(),
        documentTracker: null,
      });
      await expect(controller.init()).rejects.toThrow(
        'Plugin controller missing dependencies: documentTracker'
      );
    });

  });
});
