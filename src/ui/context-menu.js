/**
 * src/ui/context-menu.js — Context menu integration for zTrM.
 *
 * Uses Zotero.MenuManager API (Zotero 8+) for item context menu integration.
 * Falls back to manual XUL menuitem creation if MenuManager is unavailable.
 */

/**
 * Create a context menu manager using Zotero.MenuManager.
 * @param {Object} config - Configuration with pluginID, logger, and sendItems function.
 * @returns {Object} Context menu manager with init() and shutdown().
 */
function createContextMenu({ pluginID, logger, sendItems }) {
  let registeredMenuID = null;
  let manualMenuitem = null;

  /**
   * Register the context menu with Zotero.MenuManager.
   */
  function init() {
    if (registeredMenuID) {
      return;
    }

    // Try MenuManager first (Zotero 8+)
    try {
      registeredMenuID = Zotero.MenuManager.registerMenu({
        menuID: "ztrm-send-to-remarkable",
        pluginID,
        target: "main/library/item",

        menus: [
          {
            menuType: "menuitem",
            // Use plain label.  Zotero 9's Fluent loader auto-discovers FTL files
            // asynchronously after startup(), which triggers "uncaught exception of
            // undefined" errors — even when using l10nID or dataL10nId with MenuManager.
            // The label is set directly via setAttribute in onShowing for reliability.
            label: "Send to reMarkable",

            onShowing(_event, context) {
              try {
                // Set the label directly — Fluent l10nID/dataL10nId with MenuManager
                // triggers Zotero 9's async FTL auto-discovery, which causes "uncaught
                // exception of undefined" errors.  Direct setAttribute bypasses Fluent.
                // NOTE: Use context.menuElem (not context.element) — MenuManager passes
                // the XUL <menuitem> element as menuElem, not element.
                if (context.menuElem && typeof context.menuElem.setAttribute === "function") {
                  context.menuElem.setAttribute("label", "Send to reMarkable");
                }

                const items = context.items ?? [];

                // Visibility: show if at least one selected item can become a
                // collection member.  Do NOT restrict to items that already have PDFs —
                // any valid Zotero item may be added regardless of PDF presence.
                const applicable = items.some(item => {
                  if (!item) return false;
                  if (item.deleted) return false;
                  // Regular item, note → always applicable
                  if (item.isRegularItem?.() || item.isNote?.()) return true;
                  // Attachment → applicable (will resolve to parent if needed)
                  if (item.isAttachment?.()) return true;
                  // Annotation → applicable if it has an owning attachment
                  if (item.isAnnotation) return true;
                  return false;
                });

                context.setVisible(applicable);
              } catch (error) {
                logger.error(
                  `Unable to show zTrM item menu: ${error?.stack || error?.message || String(error)}`
                );

                context.setVisible(false);
              }
            },

            onCommand(_event, context) {
              // Fire-and-forget: do NOT return a promise from this handler.
              // Zotero's XUL event system treats detached promises as "uncaught
              // (in promise) undefined" errors on post-startup.
              // Use detached async with rejection handler so that _sendItemsToRm()
              // failures are logged even when the promise is not awaited.
              void Promise.resolve(sendItems(context.items ?? []))
                .catch(error => {
                  logger.error(
                    `Send-to-reMarkable command failed: ${error?.stack || error?.message || String(error)}`
                  );
                });
            }
          }
        ]
      });

      if (!registeredMenuID) {
        throw new Error("Zotero.MenuManager rejected the menu registration");
      }

      logger.info(`Context menu registered with MenuManager (${registeredMenuID})`);
    } catch (error) {
      logger.warn(`MenuManager registration failed, falling back to manual XUL menuitem: ${error.message}`);
      registerManualMenuitem();
    }
  }

  /**
   * Register a manual XUL menuitem in the item context menu (fallback).
   */
  function registerManualMenuitem() {
    try {
      const windows = Zotero.getMainWindows();
      for (const win of windows) {
        if (!win.ZoteroPane) continue;
        const doc = win.document;

        // Skip if already added
        if (doc.getElementById('ztrm-context-menuitem')) {
          continue;
        }

        const menuitem = doc.createXULElement('menuitem');
        menuitem.id = 'ztrm-context-menuitem';
        menuitem.setAttribute('label', 'Send to reMarkable');
        menuitem.setAttribute('observes', 'ztrm-context-menu-observer');

        // Add command handler — detached async with rejection handler (correction #10)
        menuitem.addEventListener('command', () => {
          const items = win.ZoteroPane.getSelectedItems();
          void Promise.resolve(sendItems(items))
            .catch(error => {
              logger.error(
                `Send-to-reMarkable command failed: ${error?.stack || error?.message || String(error)}`
              );
            });
        });

        // Insert before the context menu separator (if present)
        const sep = doc.getElementById('zotero-itemmenu-separator-1');
        if (sep) {
          sep.parentNode.insertBefore(menuitem, sep);
        } else {
          const menu = doc.getElementById('zotero-itemmenu');
          if (menu) {
            menu.appendChild(menuitem);
          }
        }

        manualMenuitem = menuitem;
        logger.info('Manual XUL context menu registered');
      }
    } catch (error) {
      logger.error(`Failed to register manual context menu: ${error?.message || String(error)}`);
    }
  }

  /**
    * Unregister the context menu.
    *
    * NOTE: Do NOT call Zotero.MenuManager.unregisterMenu() manually — it causes
    * crashes when FTL files are involved because _unregisterByPluginID does
    * additional Fluent cleanup that unregisterMenu() skips.  Zotero will
    * automatically clean up all menus registered with this pluginID when the
    * plugin is disabled or Zotero quits.
    *
    * @param {Object} options - Shutdown options.
    * @param {boolean} [options.appShutdown=false] - True when called during
    *   Zotero APP_SHUTDOWN.  When true, skip DOM manipulation that can cause
    *   a segfault while Gecko's window watcher is being torn down.
    */
    function shutdown(options = {}) {
      const { appShutdown = false } = options;

      // Let Zotero handle MenuManager cleanup automatically via _unregisterByPluginID.
      registeredMenuID = null;

      if (manualMenuitem && !appShutdown) {
        try {
          const doc = manualMenuitem.ownerDocument;
          if (doc && manualMenuitem.parentNode) {
            manualMenuitem.parentNode.removeChild(manualMenuitem);
          }
          manualMenuitem = null;
          logger.info("Manual context menu unregistered");
        } catch (error) {
          logger.error(`Failed to unregister manual context menu: ${error?.message || String(error)}`);
        }
      } else if (manualMenuitem && appShutdown) {
        // Skip DOM removal during APP_SHUTDOWN — the window's DOM is already
        // being destroyed by Zotero.  Just null out the reference to avoid
        // accessing a torn-down document.
        manualMenuitem = null;
      }

      logger.info("Context menu shutdown complete (MenuManager cleanup deferred to Zotero)");
    }

  return { init, shutdown };
}

// Export for Node/test environments
if (typeof module !== "undefined" && module.exports) {
  module.exports = createContextMenu;
}