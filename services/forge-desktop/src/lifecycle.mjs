/**
 * What closing the last window does. The web profile keeps running either
 * way: closing a window never interrupts a task. macOS keeps the app in the
 * Dock, so hiding is always recoverable there; elsewhere the tray is what
 * makes a hidden window reachable again, so without one the app quits.
 *
 * Quitting is only ever asked for where it is spelled out — the tray's
 * 「退出」, the system's own quit command, or an update that needs the app to
 * leave — and is then done, not asked about again: the person who chose it
 * chose it.
 */
export function closeAction({ platform = process.platform, trayAttached = false } = {}) {
  if (platform === 'darwin') return 'hide';
  return trayAttached ? 'hide' : 'quit';
}
