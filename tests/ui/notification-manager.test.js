/**
 * tests/ui/notification-manager.test.js — Unit tests for the notification manager.
 *
 * Tests message formatting, routing, and sync result summaries.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import createNotificationManager from '../../src/ui/notification-manager.js';

// Mock Zotero global
const mockZoteroDebug = vi.fn();
globalThis.Zotero = {
  debug: mockZoteroDebug,
  getMainWindow: vi.fn(),
  ProgressWindow: vi.fn(),
};

describe('Notification Manager', () => {
  let notificationManager;
  let mockLogger;

  function createMockNotify() {
    return {
      showProgress: vi.fn(),
      showSuccess: vi.fn(),
      showError: vi.fn(),
    };
  }

  function setupMainWindow(withNotify = true) {
    const notify = withNotify ? createMockNotify() : null;
    globalThis.Zotero.getMainWindow.mockReturnValue({
      Zotero: notify ? { zTrMNotify: notify } : null,
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();

    mockLogger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };

    setupMainWindow(true);

    notificationManager = createNotificationManager(mockLogger);
  });

  it('uses Zotero ProgressWindow when no legacy notification bridge exists', () => {
    const progressWindow = {
      changeHeadline: vi.fn(),
      addDescription: vi.fn(),
      show: vi.fn(),
      startCloseTimer: vi.fn(),
    };
    Zotero.ProgressWindow.mockImplementation(() => progressWindow);
    setupMainWindow(false);

    notificationManager.showProgress('Syncing...');

    expect(progressWindow.changeHeadline).toHaveBeenCalledWith('zTrM');
    expect(progressWindow.addDescription).toHaveBeenCalledWith('Syncing...');
    expect(progressWindow.show).toHaveBeenCalled();
    expect(progressWindow.startCloseTimer).toHaveBeenCalledWith(2000);
  });

  describe('showProgress', () => {
    it('should call zTrMNotify.showProgress with the message', () => {
      notificationManager.showProgress('Syncing...');

      const win = Zotero.getMainWindow();
      expect(win.Zotero.zTrMNotify.showProgress).toHaveBeenCalledWith('Syncing...');
    });

    it('should log the message at debug level', () => {
      notificationManager.showProgress('Uploading document.pdf');

      expect(mockLogger.debug).toHaveBeenCalledWith(
        expect.stringContaining('Sync progress')
      );
    });

    it('should not throw if zTrMNotify is unavailable', () => {
      setupMainWindow(false);

      expect(() => notificationManager.showProgress('test')).not.toThrow();
    });
  });

  describe('showSuccess', () => {
    it('should call zTrMNotify.showSuccess with the message', () => {
      notificationManager.showSuccess('Sync complete');

      const win = Zotero.getMainWindow();
      expect(win.Zotero.zTrMNotify.showSuccess).toHaveBeenCalledWith('Sync complete');
    });

    it('should log at info level', () => {
      notificationManager.showSuccess('Done');

      expect(mockLogger.info).toHaveBeenCalledWith(
        expect.stringContaining('Sync success')
      );
    });
  });

  describe('showError', () => {
    it('should call zTrMNotify.showError with the message', () => {
      notificationManager.showError('Connection failed');

      const win = Zotero.getMainWindow();
      expect(win.Zotero.zTrMNotify.showError).toHaveBeenCalledWith('Connection failed');
    });

    it('should log at error level', () => {
      notificationManager.showError('Network error');

      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.stringContaining('Sync error')
      );
    });
  });

  describe('showSyncResults', () => {
    it('should return early if results is null', () => {
      expect(() => notificationManager.showSyncResults(null)).not.toThrow();
    });

    it('should return early if results is undefined', () => {
      expect(() => notificationManager.showSyncResults(undefined)).not.toThrow();
    });

    it('should show success for all successes', () => {
      const results = {
        success: [{ key: 'abc123' }, { key: 'def456' }],
        failed: [],
        skipped: [],
        conflicts: [],
      };

      notificationManager.showSyncResults(results);

      const win = Zotero.getMainWindow();
      expect(win.Zotero.zTrMNotify.showSuccess).toHaveBeenCalled();
    });

    it('should include success count in message', () => {
      const results = {
        success: [{ key: 'a' }, { key: 'b' }, { key: 'c' }],
        failed: [],
        skipped: [],
      };

      notificationManager.showSyncResults(results);

      const win = Zotero.getMainWindow();
      const callArgs = win.Zotero.zTrMNotify.showSuccess.mock.calls[0];
      expect(callArgs[0]).toContain('3 succeeded');
    });

    it('should include failure count when there are failures', () => {
      const results = {
        success: [{ key: 'a' }],
        failed: [
          { key: 'b', error: 'timeout' },
          { key: 'c', error: 'auth' },
        ],
        skipped: [],
      };

      notificationManager.showSyncResults(results);

      const win = Zotero.getMainWindow();
      const callArgs = win.Zotero.zTrMNotify.showError.mock.calls[0];
      expect(callArgs[0]).toContain('2 failed');
    });

    it('should include skip count when there are skips', () => {
      const results = {
        success: [{ key: 'a' }],
        failed: [],
        skipped: [{ key: 'b' }, { key: 'c' }],
      };

      notificationManager.showSyncResults(results);

      const win = Zotero.getMainWindow();
      const callArgs = win.Zotero.zTrMNotify.showSuccess.mock.calls[0];
      expect(callArgs[0]).toContain('2 skipped');
    });

    it('should include conflict count when there are conflicts', () => {
      const results = {
        success: [{ key: 'a' }],
        failed: [],
        skipped: [],
        conflicts: [{ type: 'pdf' }],
      };

      notificationManager.showSyncResults(results);

      const win = Zotero.getMainWindow();
      const callArgs = win.Zotero.zTrMNotify.showSuccess.mock.calls[0];
      expect(callArgs[0]).toContain('1 conflicts');
    });

    it('should log failed items with their errors', () => {
      const results = {
        success: [],
        failed: [
          { key: 'badKey', error: 'something broke' },
        ],
        skipped: [],
      };

      notificationManager.showSyncResults(results);

      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to sync badKey: something broke'
      );
    });

    it('should show error when there are failures even with successes', () => {
      const results = {
        success: [{ key: 'a' }],
        failed: [{ key: 'b', error: 'fail' }],
        skipped: [],
      };

      notificationManager.showSyncResults(results);

      const win = Zotero.getMainWindow();
      expect(win.Zotero.zTrMNotify.showError).toHaveBeenCalled();
    });

    it('should show success when only skips (no failures)', () => {
      const results = {
        success: [{ key: 'a' }],
        failed: [],
        skipped: [{ key: 'b' }],
      };

      notificationManager.showSyncResults(results);

      const win = Zotero.getMainWindow();
      expect(win.Zotero.zTrMNotify.showSuccess).toHaveBeenCalled();
    });
  });

  describe('showConflictDialog', () => {
    it('should resolve with keep_zotero when policy is not ask', async () => {
      const result = await notificationManager.showConflictDialog({
        documentId: 'doc-1',
        policy: 'keep_zotero',
      });

      expect(result).toBe('keep_zotero');
    });

    it('should resolve with keep_rm when user declines keep_zotero', async () => {
      const win = { document: {}, confirm: vi.fn().mockReturnValue(false) };
      globalThis.Zotero.getMainWindow.mockReturnValue(win);

      const result = await notificationManager.showConflictDialog({
        documentId: 'doc-1',
        policy: 'ask',
      });

      expect(result).toBe('keep_rm');
    });

    it('should default to keep_zotero on error', async () => {
      globalThis.Zotero.getMainWindow.mockReturnValue(null);

      const result = await notificationManager.showConflictDialog({
        documentId: 'doc-1',
        policy: 'ask',
      });

      expect(result).toBe('keep_zotero');
    });
  });

  describe('clearNotifications', () => {
    it('should clear current notification reference', () => {
      expect(() => notificationManager.clearNotifications()).not.toThrow();
    });
  });
});
