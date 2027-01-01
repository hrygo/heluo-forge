import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function makeDocument() {
  const head = [];
  const listeners = new Map();
  const document = {
    hidden: false,
    head: {
      appendChild(element) { head.push(element); },
    },
    querySelector(selector) {
      const match = /^style\[data-plugin-css="([^"]+)"\]$/u.exec(selector);
      if (!match) return null;
      return head.find((element) => element.dataset?.pluginCss === match[1]) ?? null;
    },
    createElement(tagName) {
      return {
        tagName: String(tagName).toUpperCase(),
        dataset: {},
        textContent: '',
        remove() {
          const index = head.indexOf(this);
          if (index >= 0) head.splice(index, 1);
        },
      };
    },
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(callback);
    },
    removeEventListener(type, callback) {
      listeners.get(type)?.delete(callback);
    },
  };
  return { document, head, listeners };
}

function createFakeReact() {
  const base = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    forwardRef: (render) => render,
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: (initial) => ({ current: initial }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useCallback: (cb) => cb,
    useMemo: (fn) => fn(),
    useId: () => 'fmail-res-test-id',
  };
  return new Proxy(base, {
    get(target, key) {
      return key in target ? target[key] : () => {};
    },
  });
}

function loadClientBundle({
  withResourcesService = true,
  fetchImpl,
  enableEventSource = false,
} = {}) {
  const source = readFileSync(CLIENT_FILE, 'utf8');
  const doc = makeDocument();
  const fakeReact = createFakeReact();
  const winListeners = new Map();
  const declared = new Set();
  const injections = new Map();
  const effects = [];
  const openedSources = [];
  let captured = null;
  let timerSeq = 1;
  const timers = new Map();

  // Mirrors real `@deepseek-ai/dsh-client-resources`:
  // failure frames preserve last `value`; only provider disposal (`detach`) resets to `{ status: 'none', value: undefined }`.
  let activeProvider = null;
  const records = new Map();
  let registerCalls = 0;
  let disposeCalls = 0;

  function ensureRecord(address) {
    if (!records.has(address)) {
      records.set(address, {
        address,
        state: { status: 'none', value: undefined, failure: undefined },
        holders: 0,
        controller: null,
        listeners: new Set(),
      });
    }
    return records.get(address);
  }

  function setRecordState(record, next) {
    record.state = next;
    for (const listener of [...record.listeners]) listener(next);
  }

  function startRecord(record) {
    if (!activeProvider) return;
    const controller = new AbortController();
    record.controller = controller;
    setRecordState(record, { status: 'loading', value: undefined, failure: undefined });
    void (async () => {
      try {
        for await (const frame of activeProvider.open(record.address, { signal: controller.signal })) {
          if (controller.signal.aborted) break;
          if (frame.ok) {
            setRecordState(record, { status: 'live', value: frame.value, failure: undefined });
          } else {
            setRecordState(record, { status: 'failed', value: record.state.value, failure: frame.error });
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) throw err;
      }
    })();
  }

  function stopRecord(record) {
    record.controller?.abort();
    record.controller = null;
  }

  const resourcesService = {
    register(provider) {
      if (activeProvider) throw new Error('duplicate provider');
      registerCalls += 1;
      activeProvider = provider;
      for (const rec of records.values()) {
        if (rec.holders > 0) startRecord(rec);
        else setRecordState(rec, { status: 'loading', value: undefined, failure: undefined });
      }
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        disposeCalls += 1;
        if (activeProvider === provider) {
          activeProvider = null;
          for (const rec of records.values()) {
            stopRecord(rec);
            setRecordState(rec, { status: 'none', value: undefined, failure: undefined });
          }
        }
      };
    },
    subscribe(address, listener) {
      const rec = ensureRecord(address);
      rec.listeners.add(listener);
      rec.holders += 1;
      if (rec.holders === 1 && activeProvider) startRecord(rec);
      return () => {
        rec.listeners.delete(listener);
        rec.holders = Math.max(0, rec.holders - 1);
        if (rec.holders === 0) {
          stopRecord(rec);
          setRecordState(rec, {
            status: activeProvider ? 'loading' : 'none',
            value: undefined,
            failure: undefined,
          });
        }
      };
    },
    getState(address) {
      return ensureRecord(address).state;
    },
  };

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.onmessage = null;
      this.onerror = null;
      openedSources.push(this);
    }
    emit(payload) {
      if (!this.closed && typeof this.onmessage === 'function') {
        this.onmessage({ data: JSON.stringify(payload) });
      }
    }
    close() {
      this.closed = true;
    }
  }

  const sandbox = {
    window: {
      __ModuleLoader__: { load(definition) { captured = definition; } },
      addEventListener(type, cb) {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type).add(cb);
      },
      removeEventListener(type, cb) {
        winListeners.get(type)?.delete(cb);
      },
      ...(enableEventSource ? { EventSource: FakeEventSource } : {}),
    },
    document: doc.document,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout(cb, delay) {
      const id = timerSeq++;
      const handle = setTimeout(() => {
        timers.delete(id);
        cb();
      }, Math.min(Number(delay) || 0, 10));
      timers.set(id, handle);
      return id;
    },
    clearTimeout(id) {
      const handle = timers.get(id);
      if (handle) {
        clearTimeout(handle);
        timers.delete(id);
      }
    },
    fetch: fetchImpl ?? (async () => ({
      ok: true,
      status: 200,
      text: async () => '{}',
      json: async () => ({}),
    })),
    URL,
    AbortController,
  };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(source, sandbox, { filename: CLIENT_FILE });

  const exported = captured.factory((name) => {
    if (name === 'react') return fakeReact;
    throw new Error(`unexpected module request: ${name}`);
  });

  const ctx = {
    get() { return undefined; },
    effect(cb) {
      const cleanup = cb();
      if (typeof cleanup === 'function') effects.push(cleanup);
      return () => {};
    },
    inject(services, cb) {
      if (Array.isArray(services) && services.length === 1 && services[0] === 'resources') {
        if (!withResourcesService) return () => {};
        return cb({ resources: resourcesService });
      }
      return () => {};
    },
    slots: {
      inject(name, cb) {
        const rec = { name, cb, cleanup: undefined };
        if (!injections.has(name)) injections.set(name, []);
        injections.get(name).push(rec);
        if (declared.has(name)) rec.cleanup = cb();
        return () => {
          if (typeof rec.cleanup === 'function') rec.cleanup();
        };
      },
      register(options, component) {
        if (!declared.has(options.name)) throw new Error(`slot ${options.name} not declared`);
        void component;
        return () => {};
      },
    },
  };

  function declareAll() {
    for (const [name, list] of injections) {
      declared.add(name);
      for (const rec of list) {
        if (!rec.cleanup) rec.cleanup = rec.cb();
      }
    }
  }

  function cleanup() {
    for (const fn of effects.splice(0).reverse()) fn();
    for (const handle of timers.values()) clearTimeout(handle);
    timers.clear();
  }

  return {
    exported,
    ctx,
    declareAll,
    cleanup,
    resourcesService,
    openedSources,
    getStats: () => ({ registerCalls, disposeCalls, hasProvider: Boolean(activeProvider) }),
  };
}

const flush = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));

function makeConnectedSnapshot(overrides = {}) {
  return {
    initialized: true,
    iamDenied: false,
    offline: false,
    bootstrap: {
      visible: true,
      account: { accountId: 'acc_a', email: addr('alice') },
      bound: true,
      localReadOnly: false,
      auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: '2027-01-01T00:00:00.000Z' },
      transport: { available: true },
      capabilities: {
        supportsFolderRole: true,
        supportsSentLookup: true,
        supportsOab: true,
        supportsReadState: true,
        supportsAttachmentDownload: true,
        supportsNativeFileActions: false,
        supportsRecall: true,
      },
      settings: null,
      sync: { inFlight: false },
      unreadCount: 3,
      activeDraftCount: 1,
    },
    statusMessage: '',
    statusNonce: 0,
    toastItem: null,
    syncInFlight: false,
    quickOverlayOpen: false,
    pendingNavigation: null,
    priorityUnreadCount: 2,
    outstandingCommitmentsCount: 1,
    ...overrides,
  };
}

function makeFakeStore(initialSnapshot, apiHandler) {
  let snap = initialSnapshot;
  const listeners = new Set();
  return {
    getSnapshot: () => snap,
    setSnapshot(next) {
      snap = next;
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    apiFetch: apiHandler,
  };
}

test('Q6 URI helpers build and strictly validate dsh-resource://mail/* URIs', () => {
  const h = loadClientBundle({ withResourcesService: false });
  try {
    const {
      MAIL_RESOURCE_PROTOCOL,
      MAIL_SUMMARY_RESOURCE_URI,
      buildMailMessageResourceUri,
      buildMailThreadResourceUri,
      buildMailAttachmentsResourceUri,
      parseMailResourceUri,
    } = h.exported;

    assert.equal(MAIL_RESOURCE_PROTOCOL, 'mail');
    assert.equal(MAIL_SUMMARY_RESOURCE_URI, 'dsh-resource://mail/summary');
    assert.equal(buildMailMessageResourceUri('m_1'), 'dsh-resource://mail/message/m_1');
    assert.equal(buildMailThreadResourceUri('t:2'), 'dsh-resource://mail/thread/t%3A2');
    assert.equal(buildMailAttachmentsResourceUri('m_3'), 'dsh-resource://mail/attachments/m_3');

    const plain = (v) => JSON.parse(JSON.stringify(v));
    assert.deepEqual(plain(parseMailResourceUri('dsh-resource://mail/summary')), { kind: 'summary' });
    assert.deepEqual(plain(parseMailResourceUri('dsh-resource://mail/message/m_1')), { kind: 'message', messageId: 'm_1' });
    assert.deepEqual(plain(parseMailResourceUri('dsh-resource://mail/thread/t%3A2')), { kind: 'thread', messageId: 't:2' });
    assert.deepEqual(plain(parseMailResourceUri('dsh-resource://mail/attachments/m_3')), { kind: 'attachments', messageId: 'm_3' });

    const invalid = [
      '',
      'https://mail/message/m_1',
      'dsh-resource://other/message/m_1',
      'dsh-resource://mail/',
      'dsh-resource://mail/message/',
      'dsh-resource://mail/message/../secret',
      'dsh-resource://mail/message/a%2fb',
      'dsh-resource://mail/message/a%5cb',
      'dsh-resource://mail/message/m_1?token=1',
      'dsh-resource://mail/message/m_1#section',
      'dsh-resource://mail/unknown/m_1',
      'dsh-resource://mail/summary/extra',
      `dsh-resource://mail/message/${'x'.repeat(129)}`,
      'dsh-resource://mail/message/bad space',
      'dsh-resource://mail/message/bad\nctrl',
      'dsh-resource://mail/message/%E0%A4%A',
    ];
    for (const bad of invalid) {
      assert.equal(parseMailResourceUri(bad), null, `must reject invalid URI: ${JSON.stringify(bad)}`);
    }
  } finally {
    h.cleanup();
  }
});

test('Q6 provider projects message/thread/attachments/summary safely without HTML, disk paths, spam body, or summary PII', async () => {
  const h = loadClientBundle({ withResourcesService: false });
  try {
    const store = makeFakeStore(makeConnectedSnapshot(), async (endpoint) => {
      if (endpoint === '/resources/messages/m_clean') {
        return {
          ok: true,
          status: 200,
          data: {
            id: 'm_clean',
            folderId: 'inbox',
            folderName: '收件箱',
            spamState: 'clean',
            direction: 'inbound',
            isRead: false,
            from: { name: '张三', email: addr('zhangsan') },
            to: [{ name: '李四', email: addr('lisi') }],
            cc: [],
            subject: '季度评审',
            snippet: '你好 评审会',
            receivedAt: '2027-01-01T08:00:00.000Z',
            bodyText: '你好 评审会',
            bodyHydrated: true,
            bodyUnavailableReason: null,
            hasAttachment: true,
            attachmentCount: 1,
            priority: 'P0',
            prioritySource: 'system_direct',
            triageState: 'open',
            snoozeUntil: null,
            threadId: 'th_1',
            replied: false,
          },
        };
      }
      if (endpoint === '/resources/messages/m_spam') {
        return {
          ok: true,
          status: 200,
          data: {
            id: 'm_spam',
            folderId: 'spam',
            spamState: 'spam',
            subject: '可疑邮件',
            snippet: '恶意摘要必须清空',
            bodyText: '恶意正文必须清空',
            hasAttachment: false,
            attachmentCount: 0,
          },
        };
      }
      if (endpoint === '/resources/messages/m_thread/thread') {
        return {
          ok: true,
          status: 200,
          data: {
            threadId: 'th_1',
            items: [
              { id: 't1', folderId: 'inbox', spamState: 'clean', subject: '首封', snippet: '正常摘要', receivedAt: '2027-01-01T08:00:00.000Z', isRead: true, direction: 'inbound', priority: 'P1', triageState: 'open' },
              { id: 't2', folderId: 'spam', spamState: 'spam', subject: '隔离信', snippet: '应清空', receivedAt: '2027-01-01T09:00:00.000Z', isRead: false, direction: 'inbound', priority: 'P2', triageState: 'open' },
            ],
          },
        };
      }
      if (endpoint === '/resources/messages/m_att/attachments') {
        return {
          ok: true,
          status: 200,
          data: {
            spamBlocked: false,
            attachments: [{
              id: 'att_1',
              fileName: '预算.xlsx',
              mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              byteSize: 4096,
              isInline: false,
              relPath: 'secret/local/path.xlsx',
              absPath: '/hidden/path.xlsx',
              bytes: 'RAW_BYTES_MUST_NOT_LEAK',
              cache: { status: 'ready' },
            }],
          },
        };
      }
      return { ok: false, status: 404, code: 'NOT_FOUND' };
    });

    const provider = h.exported.createMailResourceProvider({ store });

    const readOne = async (uri) => {
      const controller = new AbortController();
      const it = provider.open(uri, { signal: controller.signal })[Symbol.asyncIterator]();
      const first = await it.next();
      controller.abort();
      await it.return?.();
      return first.value;
    };

    const bad = await readOne('dsh-resource://mail/message/../etc/passwd');
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, 'INVALID_RESOURCE_URI');

    const msgClean = await readOne('dsh-resource://mail/message/m_clean');
    assert.equal(msgClean.ok, true);
    assert.equal(msgClean.value.bodyText, '你好 评审会');
    assert.equal(msgClean.value.attachmentCount, 1);
    assert.equal('bodyView' in msgClean.value, false);
    assert.equal('sanitizedHtml' in msgClean.value, false);

    const msgSpam = await readOne('dsh-resource://mail/message/m_spam');
    assert.equal(msgSpam.ok, false);
    assert.equal(msgSpam.error.code, 'INVALID_RESOURCE_PAYLOAD');

    const thread = await readOne('dsh-resource://mail/thread/m_thread');
    assert.equal(thread.ok, true);
    assert.equal(thread.value.count, 1);
    assert.equal(thread.value.messages[0].id, 't1');
    assert.equal(thread.value.messages[0].snippet, '正常摘要');

    const plain = (v) => JSON.parse(JSON.stringify(v));
    const atts = await readOne('dsh-resource://mail/attachments/m_att');
    assert.equal(atts.ok, true);
    assert.deepEqual(plain(atts.value.items), [{
      id: 'att_1',
      filename: '预算.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sizeBytes: 4096,
      isInline: false,
      cacheStatus: 'ready',
      remoteDeleted: false,
    }]);

    const summary = await readOne('dsh-resource://mail/summary');
    assert.equal(summary.ok, true);
    assert.deepEqual(plain(summary.value), {
      kind: 'summary',
      uri: 'dsh-resource://mail/summary',
      connected: true,
      localReadOnly: false,
      unreadCount: 3,
      priorityUnreadCount: 2,
      outstandingCommitmentsCount: 1,
      activeDraftCount: 1,
    });
    assert.equal('email' in summary.value, false);
    assert.equal('accountId' in summary.value, false);
  } finally {
    h.cleanup();
  }
});

test('Q6 provider invalidation pushes changed frames, deduplicates unchanged frames, and aborts in-flight fetch', async () => {
  const h = loadClientBundle({ withResourcesService: false });
  try {
    let isRead = false;
    let invListener = null;
    let abortedCount = 0;
    let callSeq = 0;
    let releaseSlow = null;

    const store = makeFakeStore(makeConnectedSnapshot(), (endpoint, init = {}) => {
      callSeq += 1;
      if (endpoint === '/resources/messages/m_live') {
        return Promise.resolve({
          ok: true,
          status: 200,
          data: {
            id: 'm_live',
            folderId: 'inbox',
            spamState: 'clean',
            isRead,
            subject: '实时更新',
            bodyText: '正文',
          },
        });
      }
      if (endpoint === '/resources/messages/m_slow') {
        return new Promise((resolve) => {
          const onAbort = () => {
            abortedCount += 1;
            resolve({ ok: false, status: 0, code: 'ABORTED' });
          };
          init.signal?.addEventListener?.('abort', onAbort, { once: true });
          releaseSlow = () => resolve({ ok: true, status: 200, data: { id: 'm_slow', spamState: 'clean', bodyText: 'late' } });
        });
      }
      return Promise.resolve({ ok: false, status: 404, code: 'NOT_FOUND' });
    });

    const provider = h.exported.createMailResourceProvider({
      store,
      subscribeInvalidations(listener) {
        invListener = listener;
        return () => { if (invListener === listener) invListener = null; };
      },
    });

    // Live updates + deduplication.
    const frames = [];
    const controller = new AbortController();
    const consumer = (async () => {
      for await (const frame of provider.open('dsh-resource://mail/message/m_live', { signal: controller.signal })) {
        frames.push(frame);
      }
    })();

    await flush();
    assert.equal(frames.length, 1);
    assert.equal(frames[0].value.isRead, false);

    // Unrelated targeted invalidation must not trigger a refetch.
    const seqBeforeUnrelated = callSeq;
    invListener?.({ kind: 'summary' });
    await flush();
    assert.equal(callSeq, seqBeforeUnrelated);

    // Same payload invalidation must not emit duplicate frame.
    invListener?.({ kind: 'message', messageId: 'm_live' });
    await flush();
    assert.equal(frames.length, 1);
    assert.ok(callSeq >= seqBeforeUnrelated + 1);

    // Changed payload emits new frame.
    isRead = true;
    invListener?.({ kind: 'message', messageId: 'm_live' });
    await flush();
    assert.equal(frames.length, 2);
    assert.equal(frames[1].value.isRead, true);

    controller.abort();
    await consumer;
    assert.equal(invListener, null, 'abort must release invalidation listener');

    // Abort in-flight fetch.
    const slowController = new AbortController();
    const slowConsumer = (async () => {
      for await (const _ of provider.open('dsh-resource://mail/message/m_slow', { signal: slowController.signal })) {
        // noop
      }
    })();
    await flush(10);
    slowController.abort();
    await slowConsumer;
    releaseSlow?.();
    assert.equal(abortedCount, 1);
  } finally {
    h.cleanup();
  }
});

test('Q6 client.apply() detaches resources on IAM sign-out (zero stale emp-a data), re-registers for emp-b, and handles absent resources service', async () => {
  let currentAccount = 'emp-a';
  const fetchImpl = async (url) => {
    const u = String(url);
    const json = (status, data) => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(data),
      json: async () => data,
    });
    if (u.includes('/availability')) return json(200, { visible: true, reachable: true, reason: 'ok' });
    if (u.includes('/bootstrap')) {
      return json(200, {
        visible: true,
        account: { accountId: currentAccount === 'emp-a' ? 'acc_a' : 'acc_b', email: addr(currentAccount) },
        bound: true,
        localReadOnly: false,
        auth: { state: 'connected', email: addr(currentAccount), lastVerifiedAt: '2027-01-01T00:00:00.000Z' },
        transport: { available: true },
        capabilities: { supportsFolderRole: true },
        unreadCount: currentAccount === 'emp-a' ? 5 : 1,
        activeDraftCount: 0,
      });
    }
    if (u.includes('/messages/m_1')) {
      return json(200, {
        id: 'm_1',
        folderId: 'inbox',
        spamState: 'clean',
        direction: 'inbound',
        isRead: false,
        subject: currentAccount === 'emp-a' ? 'A 员工机密' : 'B 员工邮件',
        bodyView: { kind: 'text', text: currentAccount === 'emp-a' ? 'A 内容' : 'B 内容' },
      });
    }
    return json(200, {});
  };

  const h = loadClientBundle({ withResourcesService: true, fetchImpl, enableEventSource: true });
  try {
    h.exported.apply(h.ctx);
    await flush();
    h.declareAll();
    await flush();

    const unsub = h.resourcesService.subscribe('dsh-resource://mail/message/m_1', () => {});
    await flush();
    const stateA = h.resourcesService.getState('dsh-resource://mail/message/m_1');
    assert.equal(stateA.status, 'live');
    assert.equal(stateA.value.subject, 'A 员工机密');
    assert.equal(h.getStats().hasProvider, true);

    // Sign out emp-a via IAM SSE: must dispose provider so host resources detach to none/undefined.
    assert.ok(h.openedSources.length >= 1);
    h.openedSources[0].emit({ signedIn: false, state: 'signed-out' });
    await flush();
    const stateOut = h.resourcesService.getState('dsh-resource://mail/message/m_1');
    assert.equal(stateOut.status, 'none');
    assert.equal(stateOut.value, undefined, 'IAM sign-out must wipe cached resource value');
    assert.equal(h.getStats().hasProvider, false);

    // Re-login as emp-b: provider re-registers and consumer gets emp-b data.
    currentAccount = 'emp-b';
    h.openedSources[0].emit({ signedIn: true, state: 'ready', principal: 'iss:emp-b' });
    await flush(40);
    const stateB = h.resourcesService.getState('dsh-resource://mail/message/m_1');
    assert.equal(stateB.status, 'live');
    assert.equal(stateB.value.subject, 'B 员工邮件');
    assert.equal(h.getStats().registerCalls, 2);
    unsub();
  } finally {
    h.cleanup();
  }

  // Minimal host without `ctx.resources` must still activate without throwing.
  const minimal = loadClientBundle({ withResourcesService: false, fetchImpl });
  try {
    minimal.exported.apply(minimal.ctx);
    await flush();
    minimal.declareAll();
    await flush();
    assert.equal(minimal.getStats().registerCalls, 0);
  } finally {
    minimal.cleanup();
  }
});
