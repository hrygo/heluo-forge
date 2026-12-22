import assert from 'node:assert/strict';
import test from 'node:test';

import { LINUX_APP_ICON_PARTS, WIN_APP_ICON_PARTS, windowIconParts } from '../src/layout.mjs';
import { createShellContext } from '../src/shell/context.mjs';
import { createWindowController } from '../src/shell/window-controller.mjs';
import { silentShellLog } from '../src/log.mjs';

function makeStubElectron(captured) {
  class FakeWebContents {
    on() {}
    setWindowOpenHandler() {}
    focus() {}
    isDestroyed() { return false; }
  }
  class FakeWebContentsView {
    constructor() { this.webContents = new FakeWebContents(); }
    setBounds() {}
    setBackgroundColor() {}
  }
  class FakeBrowserWindow {
    constructor(opts) {
      captured.push(opts);
      this.webContents = new FakeWebContents();
      this.contentView = { addChildView() {} };
    }
    setMenu() {}
    getContentSize() { return [1200, 800]; }
    isFullScreen() { return false; }
    isDestroyed() { return false; }
    on() {}
  }
  return {
    app: { getPath: () => '' },
    BrowserWindow: FakeBrowserWindow,
    WebContentsView: FakeWebContentsView,
    session: {
      defaultSession: {
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
      },
    },
    shell: { openExternal: async () => {} },
    dialog: { showMessageBox: async () => ({ response: 0 }) },
  };
}

test('windowIconParts returns platform-specific brand icon parts for Windows and Linux only', () => {
  assert.deepEqual(windowIconParts('win32'), WIN_APP_ICON_PARTS);
  assert.deepEqual(windowIconParts('linux'), LINUX_APP_ICON_PARTS);
  assert.equal(windowIconParts('darwin'), null);
});

test('window controller passes windowIcon to BrowserWindow on Windows and Linux, and omits it on macOS', () => {
  for (const [platform, iconPath, expected] of [
    ['win32', '/res/brand/app-icon.ico', '/res/brand/app-icon.ico'],
    ['linux', '/res/brand/app-icon.png', '/res/brand/app-icon.png'],
    ['darwin', '/res/brand/app-icon.png', undefined],
  ]) {
    const captured = [];
    const electron = makeStubElectron(captured);
    const context = createShellContext({ platform, dark: false });
    const controller = createWindowController({
      electron,
      options: { platform, windowIcon: iconPath },
      context,
      log: silentShellLog(),
      now: () => new Date(),
      record: () => {},
      iamLogin: { open() {}, cancel() {} },
      timing: { windowReady() {}, tell() {} },
      bridge: {},
    });
    controller.openWindow();
    assert.equal(captured.length, 1);
    assert.equal(captured[0].icon, expected, `platform=${platform}`);
  }
});
