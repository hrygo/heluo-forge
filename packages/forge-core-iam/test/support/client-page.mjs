import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

// Mount several registered slots in the same module factory, as one browser
// page does. Each component has its own hook cells and cleanup lifecycle.
export async function mountPage(fetch, { eventSource, now = Date.now(), navigator, trackEffectDeps = false, services } = {}) {
  const source = await readFile(new URL('../../client.js', import.meta.url), 'utf8');
  const components = new Map();
  const instances = new Map();
  const retired = [];
  const intervals = new Map();
  const timeouts = new Map();
  const persisted = new Map();
  let current = null;
  let nextTimer = 0;
  let clock = 0;
  let wall = now;
  const localStorage = {
    get length() { return persisted.size; },
    key: (index) => [...persisted.keys()][index] ?? null,
    getItem: (key) => persisted.get(key) ?? null,
    setItem: (key, value) => persisted.set(key, String(value)),
    removeItem: (key) => persisted.delete(key),
  };
  const depsChanged = (prev, next) => {
    if (!Array.isArray(prev) || !Array.isArray(next) || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) if (!Object.is(prev[i], next[i])) return true;
    return false;
  };
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const instance = current;
      const index = instance.cursor++;
      if (!(index in instance.cells)) instance.cells[index] = initial;
      return [instance.cells[index], (next) => {
        if (instance.closed) { instance.lateUpdates++; return; }
        instance.cells[index] = typeof next === 'function' ? next(instance.cells[index]) : next;
      }];
    },
    useRef(initial) {
      const instance = current;
      const index = instance.cursor++;
      if (!(index in instance.cells)) instance.cells[index] = { current: initial };
      return instance.cells[index];
    },
    useCallback(fn) { current.cursor++; return fn; },
    useSyncExternalStore(_subscribe, getSnapshot) { current.cursor++; return getSnapshot(); },
    useEffect(fn, deps) {
      const instance = current;
      const index = instance.cursor++;
      if (!trackEffectDeps) {
        if (!(index in instance.cells)) { instance.cells[index] = true; instance.effects.push({ index, fn }); }
        return;
      }
      const prev = instance.cells[index];
      if (!prev || deps === undefined || depsChanged(prev.deps, deps)) {
        instance.cells[index] = { deps, cleanup: prev?.cleanup ?? null };
        instance.effects.push({ index, fn });
      }
    },
  };
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const locations = [];
  const window = Object.assign(new EventTarget(), {
    __ModuleLoader__: { load(definition) {
      const plugin = definition.factory((name) => { assert.equal(name, 'react'); return React; });
      plugin.apply({ get: (name) => services?.[name], slots: {
        inject(_name, register) { register(); },
        register(options, component) { components.set(options.id, { options, component }); },
      } });
    } },
    localStorage, EventSource: eventSource, AbortSignal: globalThis.AbortSignal,
    location: { assign: (url) => locations.push(url) }, open: () => null, navigator,
  });
  class PageDate extends Date {
    static now() { return wall; }
  }
  runInNewContext(source, {
    window, document, fetch, navigator, AbortController, Date: PageDate, performance: { now: () => clock },
    setTimeout: (fn, delay = 0) => { const id = ++nextTimer; timeouts.set(id, { fn, at: clock + delay }); return id; },
    clearTimeout: (id) => timeouts.delete(id),
    setInterval: (fn) => { const id = ++nextTimer; intervals.set(id, fn); return id; },
    clearInterval: (id) => intervals.delete(id),
  });
  const flushEffects = (instance) => {
    for (const effect of instance.effects.splice(0)) {
      if (trackEffectDeps && typeof instance.cells[effect.index]?.cleanup === 'function') {
        const oldCleanup = instance.cells[effect.index].cleanup;
        const pos = instance.cleanups.indexOf(oldCleanup);
        if (pos >= 0) instance.cleanups.splice(pos, 1);
        oldCleanup();
        instance.cells[effect.index].cleanup = null;
      }
      const cleanup = effect.fn();
      if (typeof cleanup === 'function') {
        instance.cleanups.push(cleanup);
        if (trackEffectDeps && instance.cells[effect.index]) instance.cells[effect.index].cleanup = cleanup;
      }
    }
  };
  const render = (id) => {
    const instance = instances.get(id);
    assert.ok(instance, `component not mounted: ${id}`);
    instance.cursor = 0;
    current = instance;
    let tree;
    try { tree = instance.component(instance.props); }
    finally { current = null; }
    if (trackEffectDeps) flushEffects(instance);
    return tree;
  };
  const mount = (id, props = {}) => {
    assert.ok(!instances.has(id));
    const entry = components.get(id);
    assert.ok(entry, `unknown component: ${id}`);
    const injected = services && entry.options.inject?.(props.sessionId);
    const instance = { component: entry.component, props: { ...props, ...injected },
      cells: [], effects: [], cleanups: [], cursor: 0, closed: false, lateUpdates: 0 };
    instances.set(id, instance);
    render(id);
    if (!trackEffectDeps) flushEffects(instance);
  };
  const unmount = (id) => {
    const instance = instances.get(id);
    assert.ok(instance, `component not mounted: ${id}`);
    instance.closed = true;
    for (const cleanup of instance.cleanups.splice(0)) cleanup();
    instances.delete(id);
    retired.push(instance);
  };
  return {
    mount, unmount, render, storage: persisted, locations,
    async settled() { await new Promise(setImmediate); },
    async tick() { await Promise.all([...intervals.values()].map((callback) => callback())); },
    advanceTime(ms, { advanceWall = true } = {}) {
      clock += ms;
      if (advanceWall) wall += ms;
      for (const [id, timer] of timeouts) if (timer.at <= clock) { timeouts.delete(id); timer.fn(); }
    },
    focus() { window.dispatchEvent(new Event('focus')); },
    keyDown({ target, ...props } = {}) {
      const event = Object.assign(new Event('keydown', { cancelable: true }), props);
      if (target) Object.defineProperty(event, 'target', { value: target });
      window.dispatchEvent(event);
      return event;
    },
    visibility(state) {
      document.visibilityState = state;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    get intervalCount() { return intervals.size; },
    get lateUpdates() { return retired.reduce((total, instance) => total + instance.lateUpdates, 0); },
    close() {
      for (const id of [...instances.keys()]) unmount(id);
      assert.equal(intervals.size, 0);
    },
  };
}
