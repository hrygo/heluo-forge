import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function renderNotice(params) {
  const page = readFileSync(new URL('../resources/update.html', import.meta.url), 'utf8');
  const script = /<script>([\s\S]+)<\/script>/u.exec(page)[1];
  const elements = new Map();
  const signals = [];
  const made = [];
  const element = () => ({
    hidden: false,
    attributes: new Map(),
    style: {},
    textContent: '',
    children: [],
    contains(child) { return this.children.includes(child) || [...elements.values(), ...made].includes(child); },
    setAttribute(name, value) { this.attributes.set(name, value); },
    removeAttribute(name) { this.attributes.delete(name); },
    append(...children) { this.children.push(...children); },
    addEventListener(type, listener) { this[type] = listener; },
    set innerHTML(_) { assert.fail('Updates must render as text'); },
    focus() { assert.fail('The notice must not move focus on its own'); },
  });
  const document = {
    documentElement: { dataset: {} },
    activeElement: null,
    focused: true,
    hasFocus() { return this.focused; },
    getElementById(id) { return elements.get(id); },
    createElement() {
      const created = element();
      made.push(created);
      return created;
    },
  };
  for (const [, id, attributes] of page.matchAll(/ id="([\w-]+)"([^>]*)>/gu)) {
    elements.set(id, Object.assign(element(), { hidden: /\bhidden\b/u.test(attributes) }));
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
  // What the shell has of the page: the functions it can call, and the page it drives.
  const window = {};
  runInNewContext(script, {
    document, history, location, URL, URLSearchParams, window,
    requestAnimationFrame: (callback) => frames.push(callback),
  });
  while (frames.length) frames.shift()();
  return { document, elements, location, signals, window };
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
    ['locate-managed', '查看安装包'], ['retry-download', '重试下载'], ['retry-install', '重试安装'],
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

test('a download in progress shows how far it is as text, and can be ended', () => {
  const downloading = renderNotice({ expanded: '1', phase: 'downloading', version: '1.2.3', primary: 'none' });
  const progress = downloading.elements.get('progress');
  const detail = downloading.elements.get('progress-detail');
  const track = downloading.elements.get('progress-track');
  assert.equal(progress.hidden, false);
  assert.equal(detail.textContent, '正在连接更新源…');
  assert.equal(downloading.elements.get('cancel').hidden, false);
  assert.equal(downloading.elements.get('actions').hidden, false);

  downloading.window.__heluoSetProgress({ percent: 45.4, transferredBytes: 61_030_400, totalBytes: 135_266_304, bytesPerSecond: 12_884_901.9 });
  assert.equal(detail.textContent, '已下载 45% · 58.2 MB / 129.0 MB · 12.3 MB/s');
  assert.equal(downloading.elements.get('progress-fill').style.inlineSize, '45.4%');
  assert.equal(track.attributes.get('aria-valuenow'), '45.4');
  assert.equal(track.attributes.get('aria-valuetext'), '已下载 45% · 58.2 MB / 129.0 MB · 12.3 MB/s');
  assert.equal(progress.attributes.has('indeterminate'), false);

  downloading.elements.get('cancel').click();
  downloading.elements.get('cancel').click();
  assert.deepEqual(downloading.signals, ['#heluo-update-cancel', '#heluo-update-cancel']);

  // What is not a download under way offers no way to end one, and nothing listens for a click that cannot happen.
  for (const phase of ['available', 'ready', 'download-error', 'installing']) {
    const other = renderNotice({ expanded: '1', phase, version: '1.2.3' });
    assert.equal(other.elements.get('cancel').hidden, true, phase);
    assert.equal(other.elements.get('cancel').click, undefined, phase);
  }
});

test('a download whose length is not known moves a bar that claims no distance', () => {
  const { window, elements } = renderNotice({ expanded: '1', phase: 'downloading', version: '1.2.3', primary: 'none' });
  window.__heluoSetProgress({ percent: null, transferredBytes: 300_000, totalBytes: null, bytesPerSecond: 0 });
  assert.equal(elements.get('progress-detail').textContent, '已下载 293 KB');
  assert.equal(elements.get('progress').attributes.has('indeterminate'), true);
  assert.equal(elements.get('progress-fill').style.inlineSize, '');
  assert.equal(elements.get('progress-track').attributes.has('aria-valuenow'), false);
});

test('a progress report is shown only by a page that is downloading, within reach, and never as anything but numbers', () => {
  const { window, elements } = renderNotice({ expanded: '1', phase: 'downloading', version: '1.2.3', primary: 'none' });
  const detail = elements.get('progress-detail');
  const report = window.__heluoSetProgress;
  for (const meaningless of [null, undefined, '50', 7, {}, { percent: '45' }]) report(meaningless);
  assert.equal(detail.textContent, '正在连接更新源…');
  report({ percent: 140, transferredBytes: -5, totalBytes: 2 * 1024 ** 3, bytesPerSecond: 5 * 1024 ** 3 });
  assert.equal(detail.textContent, '已下载 100% · 0 KB / 2.00 GB · 5.00 GB/s');
  assert.equal(elements.get('progress-fill').style.inlineSize, '100%');
  report({ percent: 12, transferredBytes: 2048, totalBytes: null, bytesPerSecond: null });
  assert.equal(detail.textContent, '已下载 12% · 2 KB');

  for (const phase of ['available', 'ready', 'download-error', 'installing']) {
    const other = renderNotice({ expanded: '1', phase, version: '1.2.3' });
    assert.equal(other.elements.get('progress').hidden, true, phase);
    const shown = other.elements.get('progress-detail').textContent;
    other.window.__heluoSetProgress({ percent: 50, transferredBytes: 1, totalBytes: 2, bytesPerSecond: 3 });
    assert.equal(other.elements.get('progress-detail').textContent, shown, `${phase}: a report of a download changes nothing`);
  }
});

test('a collapsed entry tells how far a download is without opening', () => {
  const { window, elements, signals } = renderNotice({ phase: 'downloading', version: '1.2.3', primary: 'none' });
  assert.equal(elements.get('toggle-label').textContent, '正在下载更新');
  assert.equal(elements.get('progress').hidden, true);
  assert.equal(elements.get('cancel').hidden, true);
  assert.equal(elements.get('actions').hidden, true);
  window.__heluoSetProgress({ percent: 7.6, transferredBytes: 10, totalBytes: 130, bytesPerSecond: 4 });
  assert.equal(elements.get('toggle-label').textContent, '正在下载更新 8%');
  elements.get('update-toggle').click();
  assert.deepEqual(signals, ['#heluo-update-toggle']);
});

test('what the feed says of an update is listed as text while there is a choice to make', () => {
  const listed = (params) => renderNotice({ expanded: '1', version: '1.2.3', ...params });
  const lines = (rendered) => rendered.elements.get('notes').children.map((item) => item.textContent);

  const available = listed({ phase: 'available', primary: 'download', notes: '修复登录后偶发退出\n\n  启动更快  ' });
  assert.equal(available.elements.get('notes').hidden, false);
  assert.deepEqual(lines(available), ['修复登录后偶发退出', '启动更快']);
  assert.deepEqual(lines(listed({ phase: 'ready', primary: 'install', notes: '一条' })), ['一条']);
  assert.deepEqual(lines(listed({ phase: 'available', primary: 'download', notes: '一\n二\n三\n四\n五\n六\n七\n八' })), ['一', '二', '三', '四', '五', '六']);

  // Markup is a line of text, and not an element.
  const markup = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const fed = listed({ phase: 'available', primary: 'download', notes: markup });
  assert.deepEqual(lines(fed), [markup]);
  assert.equal(fed.elements.size, new Set([...fed.elements.keys()]).size, 'no element was made of it');

  for (const params of [
    { phase: 'downloading', primary: 'none' }, { phase: 'ready', primary: 'install', notes: ' \n ' },
    { phase: 'download-error', primary: 'retry-download', notes: '一条' }, { phase: 'opened', primary: 'exit', notes: '一条' },
  ]) {
    assert.equal(listed(params).elements.get('notes').hidden, true, JSON.stringify(params));
  }
  assert.equal(renderNotice({ phase: 'available', version: '1.2.3', primary: 'download', notes: '一条' }).elements.get('notes').hidden, true);
});
