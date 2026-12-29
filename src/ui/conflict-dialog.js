/**
 * src/ui/conflict-dialog.js — Conflict resolution dialog for zTrM.
 *
 * Displays conflict details and allows the user to choose a resolution strategy.
 */

// Cc, Ci are provided as globals by Zotero's bootstrap context.

/**
 * Create a conflict dialog instance.
 * @param {Object} logger - Logger instance.
 * @returns {Object} Conflict dialog instance.
 */
function createConflictDialog(logger) {
  let _onResolve = null;

  /**
   * Show the conflict resolution dialog.
   * @param {Object} conflict - Conflict details from the conflict detector.
   * @returns {Promise<string>} User's resolution choice.
   */
  function show(conflict) {
    return new Promise((resolve, reject) => {
      try {
        if (!conflict) {
          reject(new Error("No conflict data provided"));
          return;
        }

        const dialogUrl = "chrome://ztrm/content/ui/conflict-dialog.xhtml";
        // Keep the conflict details and resolution labels readable on first
        // open. The dialog remains resizable so users can enlarge it further.
        const features = "chrome,modal,titlebar,resizable=yes,centerscreen,width=760,height=480";
        const dialogArgs = { conflict, result: null };
        const dialogWindow = window.openDialog(
          dialogUrl,
          "_blank",
          features,
          dialogArgs
        );

        if (!dialogWindow) {
          reject(new Error("Failed to open conflict dialog"));
          return;
        }
        resolve(dialogArgs.result);

      } catch (e) {
        logger.error(`Failed to show conflict dialog: ${e.message}`);
        reject(e);
      }
    });
  }

  /**
   * Populate the dialog with conflict data.
   * @param {Window} win - Dialog window reference.
   * @param {Object} conflict - Conflict details.
   */
  function _populateDialog(win, conflict) {
    try {
      const doc = win.document;

      // Set title
      const titleEl = doc.getElementById("ztrm-conflict-title");
      if (titleEl) {
        titleEl.value = `Conflict: ${conflict.documentIdentity?.title || "Unknown Document"}`;
      }

      // Set document info
      const docEl = doc.getElementById("ztrm-conflict-document");
      if (docEl) {
        const identity = conflict.documentIdentity || {};
        docEl.value = `${identity.filename || "Unknown"} (${identity.zoteroKey || "no key"})`;
      }

      // Set conflict type
      const typeEl = doc.getElementById("ztrm-conflict-type");
      if (typeEl) {
        const typeLabels = {
          pdf: "PDF Document",
          metadata: "Metadata",
          annotation: "Annotations",
          deletion: "Deletion vs Modification",
        };
        typeEl.value = typeLabels[conflict.type] || conflict.type || "Unknown";
      }

      // Set reason
      const reasonEl = doc.getElementById("ztrm-conflict-reason");
      if (reasonEl) {
        reasonEl.textContent = conflict.reason || "Conflicting changes detected on both sides.";
      }

      // Set local version info
      const localHashEl = doc.getElementById("ztrm-conflict-local-hash");
      if (localHashEl && conflict.localFingerprint) {
        localHashEl.value = `Hash: ${conflict.localFingerprint.pdf || "N/A"}`;
      }

      const localDateEl = doc.getElementById("ztrm-conflict-local-date");
      if (localDateEl && conflict.localFingerprint?.modifiedAt) {
        localDateEl.value = `Modified: ${new Date(conflict.localFingerprint.modifiedAt).toLocaleString()}`;
      }

      // Set remote version info
      const remoteHashEl = doc.getElementById("ztrm-conflict-remote-hash");
      if (remoteHashEl && conflict.remoteFingerprint) {
        remoteHashEl.value = `Hash: ${conflict.remoteFingerprint.pdf || "N/A"}`;
      }

      const remoteDateEl = doc.getElementById("ztrm-conflict-remote-date");
      if (remoteDateEl && conflict.remoteFingerprint?.modifiedAt) {
        remoteDateEl.value = `Modified: ${new Date(conflict.remoteFingerprint.modifiedAt).toLocaleString()}`;
      }

      // Set default radio selection based on policy
      const radioGroup = doc.getElementById("ztrm-conflict-policy");
      if (radioGroup && conflict.defaultPolicy) {
        radioGroup.setAttribute("value", conflict.defaultPolicy);
      }

      // Bind accept button
      const acceptBtn = doc.querySelector("[button='accept']");
      if (acceptBtn) {
        // The dialog's built-in accept button handling
      }

      // Listen for dialog close with result
      win.addEventListener("dialog", (event) => {
        if (_onResolve && event.detail) {
          _onResolve(event.detail);
        }
      }, false);

    } catch (e) {
      logger.error(`Failed to populate conflict dialog: ${e.message}`);
    }
  }

  /**
   * Clean up event listeners and state.
   */
  function _cleanup() {
    _onResolve = null;
  }

  /**
   * Handle the accept button click.
   * @param {Window} win - Dialog window reference.
   */
  function handleAccept(win) {
    try {
      const policy = win.document.getElementById("ztrm-conflict-policy")?.value;

      if (policy && [
        "keep_local",
        "keep_remote",
        "merge_annotations",
      ].includes(policy)) {
        // Gate 6.3: MUST call _onResolve before close — otherwise the Promise hangs forever
        if (_onResolve) {
          _onResolve(policy);
        }
        win.close();
      } else {
        logger.warn(`Invalid conflict resolution policy: ${policy}`);
      }
    } catch (e) {
      logger.error(`Failed to handle accept: ${e.message}`);
    }
  }

  /**
   * Handle the cancel button click.
   * @param {Window} win - Dialog window reference.
   */
  function handleCancel(win) {
    try {
      _onResolve(null);
      win.close();
    } catch (e) {
      logger.error(`Failed to handle cancel: ${e.message}`);
    }
  }

  return { show, handleAccept, handleCancel };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createConflictDialog;
}
