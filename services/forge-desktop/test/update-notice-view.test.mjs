import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function renderNotice(params) {
  const page = readFileSync(new URL('../resources/update.html', import.meta.url), 'utf8');
  const script = /<script>([\s\S]+)<\/script>/u.exec(page)[1];
  const elements = new Map();
  const signals = [];
  const document = {
    documentElement: { dataset: {} },
    activeElement: null,
    focused: true,
    hasFocus() { return this.focused; },
    getElementById(id) { return elements.get(id); },
  };
  for (const [, id, attributes] of page.matchAll(/ id="([\w-]+)"([^>]*)>/gu)) {
    elements.set(id, {
      hidden: /\bhidden\b/u.test(attributes),
      attributes: new Map(),
      contains(element) { return [...elements.values()].includes(element); },
      setAttribute(name, value) { this.attributes.set(name, value); },
      addEventListener(type, listener) { this[type] = listener; },
      set innerHTML(_) { assert.fail('Updates must render as text'); },
      focus() { assert.fail('The notice must not move focus on its own'); },
    });
  }
  const location = {
    href: `file:///brand/update.html?${new URLSearchParams(params)}`,
    get search() { return new URL(this.href).search; },
    get hash() { return new URL(this.href).hash; },
    set hash(hash) {
      if (this.hash === hash) return;
      this.href += hash;
      signals.push(hash);
    },
  };
  const history = { replaceState(_state, _unused, url) { location.href = String(url); } };
  const frames = [];
  runInNewContext(script, {
    document, history, location, URL, URLSearchParams,
    requestAnimationFrame: (callback) => frames.push(callback),
  });
  while (frames.length) frames.shift()();
  return { document, elements, location, signals };
}

test('the collapsed entry exposes pending status and only sends the toggle signal', () => {
  const { elements, signals } = renderNotice({ phase: 'ready', primary: 'install', canLocate: '1', canSnooze: '1' });
  const toggle = elements.get('update-toggle');
  assert.equal(toggle.attributes.get('aria-expanded'), 'false');
  assert.equal(elements.get('toggle-label').textContent, '更新待安装');
  assert.equal(elements.get('card').hidden, true);
  for (const action of ['primary', 'locate', 'snooze']) assert.equal(elements.get(action).hidden, true);
  toggle.click();
  assert.deepEqual(signals, ['#heluo-update-toggle']);
});

test('the expanded notice presents each allowed primary action and emits fixed signals on repeated clicks', () => {
  const actions = [
    ['install', '安装更新'], ['open-dmg', '打开安装包'], ['open-deb', '打开系统安装器'],
    ['locate-zip', '查看 ZIP'], ['locate-managed', '查看安装包'], ['retry-download', '重试下载'], ['retry-install', '重试安装'],
    ['retry-open', '重试打开'], ['exit', '退出小原 Work'],
  ];
  for (const [primary, label] of actions) {
    const { elements, location, signals } = renderNotice({ expanded: '1', primary });
    assert.equal(elements.get('card').hidden, false);
    assert.equal(elements.get('update-toggle').attributes.get('aria-expanded'), 'true');
    assert.equal(elements.get('primary').textContent, label);
    elements.get('primary').click();
    elements.get('primary').click();
    assert.deepEqual(signals, ['#heluo-update-primary', '#heluo-update-primary']);
    assert.equal(new URLSearchParams(location.search).get('primary'), primary);
    assert.equal(location.hash, '');
  }
});

test('the Windows employee notice instructs administrators to retain the old delivery', () => {
  const { elements } = renderNotice({ expanded: '1', phase: 'ready', primary: 'locate-managed' });
  assert.match(elements.get('update-detail').textContent, /管理员维护.*保留旧版交付归档/u);
});

test('phase text stays specific and all dynamic labels render as plain text', () => {
  const cases = [
    ['ready', '小原 Work v1.2.3 已下载'], ['download-error', '更新下载失败'],
    ['open-error', '无法打开安装包'], ['opened', '已打开安装包'],
    ['apply-error', '更新安装未完成'], ['installing', '正在准备安装更新'], ['pending', '等待 v1.2.3 安装完成'], ['updated', '已更新至 v1.2.3'],
  ];
  for (const [phase, title] of cases) {
    const { elements } = renderNotice({ expanded: '1', phase, version: '1.2.3', primary: 'none' });
    assert.equal(elements.get('update-title').textContent, title);
    assert.equal(elements.get('primary').hidden, true);
  }
  const version = '<img src="invalid">';
  const { document, elements, signals } = renderNotice({
    expanded: '1', phase: 'ready', version, primary: 'constructor', canLocate: 'true', canSnooze: 'true', dark: '1',
  });
  assert.equal(elements.get('update-title').textContent, `小原 Work v${version} 已下载`);
  assert.equal(elements.get('announcement').textContent, `小原 Work v${version} 已下载`);
  assert.equal(document.documentElement.dataset.theme, 'dark');
  for (const action of ['primary', 'locate', 'snooze']) assert.equal(elements.get(action).hidden, true);
  assert.deepEqual(signals, []);
});

test('an opened package can be reopened, and a pending handoff names the separate package target', () => {
  const opened = renderNotice({ expanded: '1', phase: 'opened', primary: 'exit', canReopen: '1' });
  assert.equal(opened.elements.get('primary').textContent, '退出小原 Work');
  assert.equal(opened.elements.get('reopen').hidden, false);
  opened.elements.get('reopen').click();
  assert.deepEqual(opened.signals, ['#heluo-update-reopen']);

  const pending = renderNotice({ expanded: '1', phase: 'pending', primary: 'locate-package', version: '0.3.0', packageVersion: '0.4.0' });
  assert.equal(pending.elements.get('update-title').textContent, '等待 v0.3.0 安装完成');
  assert.equal(pending.elements.get('primary').textContent, '查看 v0.4.0 安装包');
  assert.equal(pending.elements.get('reopen').hidden, true);
});

test('installation problems select fixed explanations and discard unknown detail', () => {
  const problems = [
    ['stop', /工作台暂未退出/u], ['start', /无法启动安装程序/u],
    ['permission', /系统未授予安装权限/u], ['record', /暂时无法保存更新状态/u],
    ['file:///install/package.dmg', /请完成当前任务后重新处理更新/u],
  ];
  for (const [problem, explanation] of problems) {
    const { elements } = renderNotice({ expanded: '1', phase: 'apply-error', problem });
    assert.match(elements.get('update-detail').textContent, explanation);
  }
});

test('locate and snooze are independently gated and Escape requires focus in the expanded notice', () => {
  const { document, elements, signals } = renderNotice({ expanded: '1', canLocate: '1', canSnooze: '1' });
  const notice = elements.get('notice');
  const locate = elements.get('locate');
  const snooze = elements.get('snooze');
  assert.equal(locate.hidden, false);
  assert.equal(snooze.hidden, false);
  locate.click();
  snooze.click();
  let prevented = false;
  const escape = { key: 'Escape', preventDefault() { prevented = true; } };
  notice.keydown(escape);
  document.activeElement = locate;
  document.focused = false;
  notice.keydown(escape);
  assert.equal(prevented, false);
  document.focused = true;
  notice.keydown(escape);
  assert.equal(prevented, true);
  assert.deepEqual(signals, ['#heluo-update-locate', '#heluo-update-snooze', '#heluo-update-snooze']);

  const expanded = renderNotice({ expanded: '1', canLocate: '1' });
  expanded.document.activeElement = expanded.elements.get('update-toggle');
  expanded.elements.get('notice').keydown(escape);
  assert.deepEqual(expanded.signals, ['#heluo-update-toggle']);

  const collapsed = renderNotice({ canSnooze: '1' });
  collapsed.document.activeElement = collapsed.elements.get('update-toggle');
  collapsed.elements.get('notice').keydown(escape);
  assert.deepEqual(collapsed.signals, []);
});

test('available, downloading, disk problem and locate-nsis render clear user guidance', () => {
  const available = renderNotice({ expanded: '1', phase: 'available', version: '1.2.3', primary: 'download', canSnooze: '1' });
  assert.equal(available.elements.get('update-title').textContent, '发现新版本 v1.2.3');
  assert.equal(available.elements.get('primary').textContent, '下载更新');
  assert.equal(available.elements.get('snooze').hidden, false);

  const downloading = renderNotice({ expanded: '1', phase: 'downloading', version: '1.2.3', primary: 'none' });
  assert.equal(downloading.elements.get('update-title').textContent, '正在下载 v1.2.3');
  assert.equal(downloading.elements.get('primary').hidden, true);

  const locateNsis = renderNotice({ expanded: '1', phase: 'ready', version: '1.2.3', primary: 'locate-nsis' });
  assert.equal(locateNsis.elements.get('primary').textContent, '打开安装包所在文件夹');
  assert.match(locateNsis.elements.get('update-detail').textContent, /覆盖当前安装目录/u);

  const diskError = renderNotice({ expanded: '1', phase: 'download-error', primary: 'retry-download', problem: 'disk' });
  assert.match(diskError.elements.get('update-detail').textContent, /磁盘空间不足/u);
});
