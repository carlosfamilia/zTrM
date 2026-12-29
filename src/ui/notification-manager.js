/**
 * src/ui/notification-manager.js — Notification system for zTrM.
 *
 * Handles displaying sync progress, results, and error notifications to the user.
 */

/**
 * Create a notification manager.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Notification manager instance.
 */
function createNotificationManager(logger) {
  let _currentNotification = null;

  /**
   * Show a short Zotero notification.
   *
   * Older development builds exposed a zTrMNotify bridge from the main
   * window. Production builds do not install that bridge, so ProgressWindow
   * is the canonical notification path.
   */
  function _showNotification(message, { title = "zTrM", duration = 3000 } = {}) {
    try {
      if (typeof Zotero !== "undefined" && Zotero.isShuttingDown) return;

      const win = Zotero.getMainWindow();
      const bridge = win?.Zotero?.zTrMNotify;
      if (bridge) return bridge;

      const progressWindow = new Zotero.ProgressWindow({
        window: win || undefined,
        closeOnClick: true,
      });
      progressWindow.changeHeadline(title);
      progressWindow.addDescription(message);
      progressWindow.show();
      progressWindow.startCloseTimer(duration);
    } catch (e) {
      logger.error(`Failed to show notification: ${e.message}`);
    }
  }

  /**
   * Show a sync progress notification.
   * @param {string} message - Progress message.
   */
  function showProgress(message) {
    try {
      // Use Zotero's built-in notification system
      const win = Zotero.getMainWindow();
      const bridge = win?.Zotero?.zTrMNotify;
      if (bridge) {
        bridge.showProgress(message);
      } else {
        _showNotification(message, { duration: 2000 });
      }

      logger.debug(`Sync progress: ${message}`);
    } catch (e) {
      logger.error(`Failed to show progress: ${e.message}`);
    }
  }

  /**
   * Show a success notification.
   * @param {string} message - Success message.
   */
  function showSuccess(message) {
    try {
      const win = Zotero.getMainWindow();
      const bridge = win?.Zotero?.zTrMNotify;
      if (bridge) {
        bridge.showSuccess(message);
      } else {
        _showNotification(message, { duration: 3000 });
      }

      logger.info(`Sync success: ${message}`);
    } catch (e) {
      logger.error(`Failed to show success: ${e.message}`);
    }
  }

  /**
   * Show an error notification.
   * @param {string} message - Error message.
   */
  function showError(message) {
    try {
      const win = Zotero.getMainWindow();
      const bridge = win?.Zotero?.zTrMNotify;
      if (bridge) {
        bridge.showError(message);
      } else {
        _showNotification(message, { title: "zTrM Error", duration: 5000 });
      }

      logger.error(`Sync error: ${message}`);
    } catch (e) {
      logger.error(`Failed to show error: ${e.message}`);
    }
  }

  /**
   * Show a sync result summary.
   * @param {Object} results - Sync execution results.
   */
  function showSyncResults(results) {
    if (!results) return;
    if (results.syncMessage) return showSuccess(results.syncMessage);
    if (results.syncNotice) return showError(results.syncNotice);

    const successCount = results.success?.length || 0;
    const failCount = results.failed?.length || 0;
    const skipCount = results.skipped?.length || 0;

    let message = `Sync complete: ${successCount} succeeded`;

    if (failCount > 0) {
      message += `, ${failCount} failed`;
    }

    if (skipCount > 0) {
      message += `, ${skipCount} skipped`;
    }

    if (results.conflicts?.length > 0) {
      message += `, ${results.conflicts.length} conflicts`;
    }

    if (failCount === 0 && skipCount === 0) {
      showSuccess(message);
    } else if (failCount > 0) {
      showError(message);
    } else {
      showSuccess(message);
    }

    // Log failed items
    if (results.failed?.length > 0) {
      for (const fail of results.failed) {
        logger.error(`Failed to sync ${fail.key}: ${fail.error}`);
      }
    }
  }

  /**
   * Show a conflict resolution dialog.
   * @param {Object} conflict - Conflict details.
   * @returns {Promise<string>} User's resolution choice.
   */
  async function showConflictDialog(conflict) {
    return new Promise((resolve) => {
      try {
        const win = Zotero.getMainWindow();

        // Create a simple dialog using Zotero's prompt service
        const msg = `Conflict detected for: ${conflict.documentId || "unknown"}\n\n` +
          `Reason: ${conflict.reason || "Both sides changed"}\n\n` +
          `Resolution policy: ${conflict.policy || "ask"}`;

        if (conflict.policy === "ask") {
          // Show a dialog with options
          const choice = win.confirm(msg + "\n\nKeep Zotero version?");
          resolve(choice ? "keep_zotero" : "keep_rm");
        } else {
          resolve(conflict.policy);
        }
      } catch (e) {
        logger.error(`Failed to show conflict dialog: ${e.message}`);
        resolve("keep_zotero"); // Default to keeping Zotero version
      }
    });
  }

  /**
   * Clear any active notifications.
   */
  function clearNotifications() {
    try {
      if (_currentNotification) {
        _currentNotification = null;
      }
    } catch (e) {
      logger.error(`Failed to clear notifications: ${e.message}`);
    }
  }

  return {
    showProgress,
    showSuccess,
    showError,
    showSyncResults,
    showConflictDialog,
    clearNotifications,
  };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createNotificationManager;
}

// Register in classic-script factory namespace for zTrM (Gate 1.1)
if (typeof globalThis !== "undefined" && globalThis.zTrMModules) {
  globalThis.zTrMModules.createNotificationManager = createNotificationManager;
}
