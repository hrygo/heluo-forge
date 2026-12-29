/**
 * Desktop OS notifications for Agent user-confirmation requests.
 *
 * Shows a native Electron `Notification` only when the workspace is loaded and
 * the main window is in the background (hidden, minimized, or unfocused). Clicking
 * the notification reveals and focuses the main window; settling the confirmation,
 * refocusing the window, or quitting the app automatically dismisses stale notices.
 */
import { TITLE } from './messages.mjs';

export function createNotificationController({ electron, options, context, log, bridge }) {
  const { platform } = options;
  const active = new Map();
  const bySession = new Map();
  let unsupportedLogged = false;

  function removeEntry(id) {
    const entry = active.get(id);
    if (!entry) return null;
    active.delete(id);
    if (entry.sessionId !== null && bySession.get(entry.sessionId) === id) {
      bySession.delete(entry.sessionId);
    }
    return entry;
  }

  function closeEntry(id) {
    const entry = removeEntry(id);
    if (!entry) return false;
    try {
      entry.notification.close?.();
    } catch {
      // Closing an already-dismissed OS notification must never throw.
    }
    return true;
  }

  function shouldNotify() {
    if (context.lifecycle.quitting || !context.ui.workspaceLoaded || context.ui.onStatusPage) return false;
    const win = context.ui.window;
    if (win === null || win.isDestroyed?.()) return false;
    // Do not disturb when the user is actively looking at the window.
    if (win.isVisible?.() && !win.isMinimized?.() && win.isFocused?.()) return false;
    return true;
  }

  function showConfirmationNotification({ id, kind = 'unknown', title, body, sessionId = null } = {}) {
    if (typeof id !== 'string' || id === '' || typeof body !== 'string' || body === '') return false;
    if (!shouldNotify()) return false;

    const Notification = electron.Notification;
    if (typeof Notification !== 'function' || (typeof Notification.isSupported === 'function' && !Notification.isSupported())) {
      if (!unsupportedLogged) {
        unsupportedLogged = true;
        log.warn('notify.unsupported', { platform });
      }
      return false;
    }

    // Coalesce repeated prompts from the same session so they do not stack in the OS tray.
    if (sessionId !== null && bySession.has(sessionId)) {
      closeEntry(bySession.get(sessionId));
    }
    if (active.has(id)) {
      closeEntry(id);
    }

    try {
      const notification = new Notification({
        title: title || `${TITLE} · 等待确认`,
        body,
        // Keep confirmation notices visible until dismissed by settle/focus/quit or the user on platforms that honor it
        // (Windows/Linux). Electron ignores `timeoutType` on macOS, where Banner vs Alert is governed by System Settings.
        timeoutType: 'never',
        ...(typeof options.windowIcon === 'string' && options.windowIcon !== '' ? { icon: options.windowIcon } : {}),
      });
      active.set(id, { notification, sessionId });
      if (sessionId !== null) bySession.set(sessionId, id);

      notification.on?.('click', () => {
        removeEntry(id);
        bridge.reveal?.();
      });
      notification.on?.('close', () => {
        removeEntry(id);
      });

      notification.show?.();
      if (platform === 'darwin') {
        try {
          electron.app?.dock?.bounce?.('informational');
        } catch {
          // Dock bounce is purely advisory.
        }
      }
      log.info('notify.shown', { kind });
      return true;
    } catch (error) {
      removeEntry(id);
      log.warn('notify.failed', { kind, message: error?.message ?? String(error) });
      return false;
    }
  }

  function dismissConfirmationNotification(id) {
    if (typeof id !== 'string' || id === '') return false;
    return closeEntry(id);
  }

  function clearConfirmationNotifications() {
    for (const id of [...active.keys()]) {
      closeEntry(id);
    }
  }

  return {
    showConfirmationNotification,
    dismissConfirmationNotification,
    clearConfirmationNotifications,
  };
}
