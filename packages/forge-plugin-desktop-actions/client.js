window.__ModuleLoader__.load({
  id: '@heluo/forge-plugin-desktop-actions',
  factory(require) {
    // §1 Constants and labels
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useState } = React;

    const PLUGIN_ID = '@heluo/forge-plugin-desktop-actions';
    const NS = 'desktop-actions';
    const MAX_PATHS = 16;

    const zh = {
      'dialog.title': '该文件夹已在工作区内',
      'dialog.description': '所选目录位于一个已注册工作区内部，请选择处理方式。',
      'dialog.workspaceLabel': '所在工作区',
      'dialog.folderLabel': '所选文件夹',
      'dialog.labelSeparator': '：',
      'dialog.reuse': '复用现有工作区',
      'dialog.independent': '添加为独立工作区',
      'dialog.cancel': '取消',
      'toast.close': '关闭',
      'error.noWorkspace': '未找到可用工作区，请先添加一个工作区。',
      'error.openSession': '无法打开新对话，请稍后重试。',
      'error.createWorkspace': '无法添加工作区，请检查目录权限后重试。',
      'error.invalidPath': '该路径无法作为文件引用写入草稿。',
    };
    const en = {
      'dialog.title': 'This folder is inside a workspace',
      'dialog.description': 'The selected folder is inside a registered workspace. Choose how to continue.',
      'dialog.workspaceLabel': 'Workspace',
      'dialog.folderLabel': 'Selected folder',
      'dialog.labelSeparator': ': ',
      'dialog.reuse': 'Reuse existing workspace',
      'dialog.independent': 'Add as separate workspace',
      'dialog.cancel': 'Cancel',
      'toast.close': 'Close',
      'error.noWorkspace': 'No workspace is available. Add a workspace first.',
      'error.openSession': 'The new conversation could not be opened. Try again.',
      'error.createWorkspace': 'The workspace could not be added. Check the folder permissions and try again.',
      'error.invalidPath': 'This path cannot be written as a file reference draft.',
    };

    // §2 Path helpers
    const CONTROL_OR_QUOTE = /[\u0000-\u001f\u007f-\u009f"]/u;

    function stripTrailingSlashes(path) {
      const slashed = String(path).replaceAll('\\', '/');
      if (/^[A-Za-z]:\/$/u.test(slashed)) return slashed;
      const trimmed = slashed.replace(/\/+$/u, '');
      return trimmed === '' ? '/' : trimmed;
    }

    function isWindowsLike(path) {
      return /^[A-Za-z]:\//u.test(path) || path.startsWith('//');
    }

    function foldCase(path) {
      return isWindowsLike(path) ? path.toLowerCase() : path;
    }

    /**
     * The @ token grammar shared with DSH's file reference: paths with
     * whitespace use the quoted `@"..."` form (a directory leaves the quote
     * open for completion); control characters and double quotes cannot be
     * represented safely and yield undefined.
     */
    function formatFileMention({ path, kind }) {
      const target = kind === 'directory' ? `${path}/` : path;
      if (CONTROL_OR_QUOTE.test(target)) return undefined;
      if (!/\s/u.test(target)) return `@${target}`;
      if (kind === 'directory') return `@"${target}`;
      return `@"${target}"`;
    }

    /** Whether `target` is `root` itself or beneath it, with the relative path when it is. */
    function pathInside(root, target) {
      if (typeof root !== 'string' || typeof target !== 'string' || root === '' || target === '') {
        return { inside: false, relative: null };
      }
      const rootSlash = stripTrailingSlashes(root);
      const targetSlash = stripTrailingSlashes(target);
      const rootFold = foldCase(rootSlash);
      const targetFold = foldCase(targetSlash);
      if (targetFold === rootFold) return { inside: true, relative: '' };
      if (rootFold === '/' || /^[a-z]:\/$/u.test(rootFold)) {
        if (!targetFold.startsWith(rootFold)) return { inside: false, relative: null };
        return { inside: true, relative: targetSlash.slice(rootSlash.length) };
      }
      if (targetFold.startsWith(`${rootFold}/`)) {
        return { inside: true, relative: targetSlash.slice(rootSlash.length + 1) };
      }
      return { inside: false, relative: null };
    }

    function basenameOf(path) {
      const trimmed = stripTrailingSlashes(path);
      const slash = trimmed.lastIndexOf('/');
      return slash >= 0 ? trimmed.slice(slash + 1) || trimmed : trimmed;
    }

    function normalizeIncomingPath(value) {
      if (typeof value !== 'string') return null;
      const trimmed = value.trim();
      if (trimmed === '' || trimmed.length > 4096) return null;
      if (/[\u0000-\u001f\u007f]/u.test(trimmed)) return null;
      const slashed = trimmed.replaceAll('\\', '/');
      const absolute = slashed.startsWith('/') || /^[A-Za-z]:\//u.test(slashed) || slashed.startsWith('//');
      return absolute ? stripTrailingSlashes(trimmed) : null;
    }

    // §3 State store for the conflict dialog and notices
    function createUiStore() {
      let snapshot = { dialog: null, toast: null };
      const listeners = new Set();
      let toastTimer = null;
      const emit = () => {
        for (const listener of [...listeners]) listener();
      };
      const setSnapshot = (next) => {
        snapshot = next;
        emit();
      };
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        notify(text) {
          if (toastTimer !== null) clearTimeout(toastTimer);
          setSnapshot({ ...snapshot, toast: { text } });
          toastTimer = setTimeout(() => {
            toastTimer = null;
            if (snapshot.toast !== null) setSnapshot({ ...snapshot, toast: null });
          }, 5000);
          toastTimer?.unref?.();
        },
        dismissToast() {
          if (toastTimer !== null) clearTimeout(toastTimer);
          toastTimer = null;
          if (snapshot.toast !== null) setSnapshot({ ...snapshot, toast: null });
        },
        ask({ folder, workspacePath }) {
          return new Promise((resolve) => {
            const choose = (choice) => {
              if (snapshot.dialog === null) return;
              setSnapshot({ ...snapshot, dialog: null });
              resolve(choice);
            };
            setSnapshot({ ...snapshot, dialog: { folder, workspacePath, choose } });
          });
        },
      };
    }

    // §4 Action execution
    function createDesktopActionController({ services, ui, t }) {
      const queue = [];
      let activeKey = null;
      let running = false;
      let disposed = false;

      const keyOf = (request) => `${request.action}\u0000${request.paths.join('\u0000')}`;

      function readEnvironmentsState() {
        const envSource = services.workspaces?.environments;
        // Transitional fallback: only when the environments observable does not
        // exist on the host service at all may workspace.path stand in once list is ready.
        if (envSource === undefined) {
          return { available: false, ready: true, rawCount: 0, byId: new Map() };
        }
        if (typeof envSource?.getSnapshot !== 'function') {
          return { available: true, ready: false, rawCount: 0, byId: new Map() };
        }
        const raw = envSource.getSnapshot();
        if (raw === null || raw === undefined) {
          return { available: true, ready: false, rawCount: 0, byId: new Map() };
        }
        let entries;
        if (Array.isArray(raw)) {
          entries = raw;
        } else if (typeof raw === 'object' && (raw.phase === undefined || raw.phase === 'ready') && Array.isArray(raw.items)) {
          entries = raw.items;
        } else {
          return { available: true, ready: false, rawCount: 0, byId: new Map() };
        }
        const byId = new Map();
        for (const entry of entries) {
          const id = typeof entry?.environmentId === 'string' && entry.environmentId !== ''
            ? entry.environmentId
            : (typeof entry?.id === 'string' && entry.id !== '' ? entry.id : null);
          if (!id || !Array.isArray(entry.resources)) continue;
          const dirs = [];
          const seen = new Set();
          for (const res of entry.resources) {
            if (res?.kind !== 'dir' || typeof res.path !== 'string' || res.path === '') continue;
            const key = foldCase(stripTrailingSlashes(res.path));
            if (seen.has(key)) continue;
            seen.add(key);
            dirs.push(res.path);
          }
          byId.set(id, dirs);
        }
        return { available: true, ready: true, rawCount: entries.length, byId };
      }

      function workspaceItems() {
        const list = services.workspaces?.list?.getSnapshot?.();
        if (!Array.isArray(list?.items)) return [];
        const envState = readEnvironmentsState();
        const result = [];
        for (const item of list.items) {
          if (!item || typeof item.workspaceId !== 'string') continue;
          let directories = [];
          if (envState.available) {
            const envId = typeof item.defaultEnvironmentId === 'string' ? item.defaultEnvironmentId : '';
            if (envId && envState.byId.has(envId)) {
              directories = envState.byId.get(envId);
            }
          } else if (typeof item.path === 'string' && item.path !== '') {
            directories = [item.path];
          }
          if (directories.length === 0) continue;
          result.push({ ...item, directories });
        }
        return result;
      }

      function deepestRootIn(directories, target) {
        let best = null;
        let bestLength = -1;
        for (const root of Array.isArray(directories) ? directories : []) {
          const contained = pathInside(root, target);
          if (!contained.inside) continue;
          const length = stripTrailingSlashes(root).length;
          if (length > bestLength) {
            best = { root, relative: contained.relative, length };
            bestLength = length;
          }
        }
        return best;
      }

      function containingWorkspace(target) {
        let best = null;
        let bestLength = -1;
        for (const workspace of workspaceItems()) {
          const hit = deepestRootIn(workspace.directories, target);
          if (!hit) continue;
          if (hit.length > bestLength) {
            best = { workspace, matchedRoot: hit.root, relative: hit.relative };
            bestLength = hit.length;
          }
        }
        return best;
      }

      function exactWorkspace(target) {
        for (const workspace of workspaceItems()) {
          for (const root of workspace.directories) {
            if (pathInside(root, target).relative === '') return workspace;
          }
        }
        return null;
      }

      function recentWorkspace() {
        const items = workspaceItems();
        if (items.length === 0) return null;
        const byId = services.sessions?.list?.getSnapshot?.()?.byId ?? {};
        let best = null;
        let bestScore = Number.NEGATIVE_INFINITY;
        for (const workspace of items) {
          let score = Number.NEGATIVE_INFINITY;
          for (const sessionId of Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []) {
            const updatedAt = Number(byId[sessionId]?.updatedAt);
            if (Number.isFinite(updatedAt) && updatedAt > score) score = updatedAt;
          }
          if (score === Number.NEGATIVE_INFINITY) {
            const parsed = Date.parse(workspace.updatedAt ?? workspace.createdAt ?? '');
            if (Number.isFinite(parsed)) score = parsed;
          }
          if (score === Number.NEGATIVE_INFINITY) score = 0;
          if (best === null || score > bestScore) {
            best = workspace;
            bestScore = score;
          }
        }
        return best;
      }

      function mentionFor({ absolutePath, kind, workspace, matchedRoot }) {
        let mentionPath = absolutePath;
        if (workspace !== null) {
          if (typeof matchedRoot === 'string' && matchedRoot !== '') {
            const contained = pathInside(matchedRoot, absolutePath);
            if (contained.inside) mentionPath = contained.relative === '' ? '.' : contained.relative;
          } else {
            const hit = deepestRootIn(workspace.directories ?? (typeof workspace.path === 'string' ? [workspace.path] : []), absolutePath);
            if (hit) mentionPath = hit.relative === '' ? '.' : hit.relative;
          }
        }
        const mention = formatFileMention({ path: mentionPath, kind });
        if (mention === undefined) return null;
        return {
          mention,
          label: basenameOf(absolutePath),
          appearance: kind === 'directory' ? 'folder' : 'file',
        };
      }

      async function openNewSession(workspaceId, mentions = []) {
        if (mentions.some((item) => item === null)) {
          ui.notify(t('error.invalidPath'));
          return false;
        }
        const prompt = mentions.map(({ mention }) => mention).join(' ');
        let opened = false;
        try {
          await services.uiWorkspace.openWorkspace(workspaceId, (sessionId) => {
            const binding = services.sessions.binding(sessionId);
            if (!binding?.ctx) throw new Error('binding unavailable');
            const resolver = services.conversation?.input;
            const face = typeof resolver?.for === 'function'
              ? resolver.for(binding.ctx)
              : (typeof resolver?.setDraft === 'function' ? resolver : null);
            if (prompt !== '') {
              let wrote = false;
              if (typeof resolver?.requestDraftInitialization === 'function') {
                const status = resolver.requestDraftInitialization(binding, { prompt, whenDraftExists: 'replace' });
                if (status === 'blocked') throw new Error('draft blocked');
                wrote = true;
              }
              if (!wrote) {
                if (typeof face?.setDraft !== 'function') throw new Error('draft unsupported');
                face.setDraft(prompt);
              }
            }
            if (typeof face?.focus === 'function') face.focus();
            opened = true;
          });
        } catch {
          opened = false;
        }
        if (!opened) ui.notify(t('error.openSession'));
        return opened;
      }

      async function createWorkspaceAndOpen(folder) {
        let created;
        try {
          created = await services.workspaces.create({ path: folder });
        } catch {
          ui.notify(t('error.createWorkspace'));
          return false;
        }
        if (typeof created?.workspaceId !== 'string') {
          ui.notify(t('error.createWorkspace'));
          return false;
        }
        return openNewSession(created.workspaceId, []);
      }

      async function runFolder(folder) {
        const exact = exactWorkspace(folder);
        if (exact !== null) {
          await openNewSession(exact.workspaceId, []);
          return;
        }
        const containing = containingWorkspace(folder);
        if (containing !== null) {
          const choice = await ui.ask({ folder, workspacePath: containing.matchedRoot });
          if (choice === 'cancel' || disposed) return;
          if (choice === 'reuse') {
            const mention = mentionFor({
              absolutePath: folder,
              kind: 'directory',
              workspace: containing.workspace,
              matchedRoot: containing.matchedRoot,
            });
            await openNewSession(containing.workspace.workspaceId, [mention]);
            return;
          }
          if (choice === 'independent') await createWorkspaceAndOpen(folder);
          return;
        }
        await createWorkspaceAndOpen(folder);
      }

      async function runFiles(paths) {
        const located = paths.map((path) => ({ path, containing: containingWorkspace(path) }));
        const firstContained = located.find(({ containing }) => containing !== null);
        const target = firstContained?.containing.workspace ?? recentWorkspace();
        if (target === null) {
          ui.notify(t('error.noWorkspace'));
          return;
        }
        const mentions = located.map(({ path, containing }) => mentionFor({
          absolutePath: path,
          kind: 'file',
          workspace: target,
          matchedRoot: containing?.workspace.workspaceId === target.workspaceId ? containing.matchedRoot : undefined,
        }));
        await openNewSession(target.workspaceId, mentions);
      }

      async function execute(request) {
        const paths = request.paths
          .map((path) => normalizeIncomingPath(path))
          .filter((path) => path !== null);
        if (paths.length === 0 || paths.length !== request.paths.length) {
          ui.notify(t('error.invalidPath'));
          return;
        }
        if (request.action === 'folder') await runFolder(paths[0]);
        else await runFiles(paths);
      }

      async function drain() {
        if (running || disposed) return;
        running = true;
        try {
          while (queue.length > 0 && !disposed) {
            const request = queue.shift();
            activeKey = keyOf(request);
            try {
              await execute(request);
            } catch {
              ui.notify(t('error.openSession'));
            } finally {
              activeKey = null;
            }
          }
        } finally {
          running = false;
        }
      }

      function ready() {
        const input = services.conversation?.input;
        const canWriteDraft = typeof input?.requestDraftInitialization === 'function'
          || typeof input?.setDraft === 'function'
          || typeof input?.for === 'function';
        const workspaceList = services.workspaces?.list?.getSnapshot?.();
        // On a cold start the host hydrates both workspaces.list and
        // workspaces.environments asynchronously; waiting until both snapshots
        // have arrived avoids false "no workspace" or duplicate-create outcomes.
        const workspacesReady = workspaceList !== null
          && workspaceList !== undefined
          && (workspaceList.phase === undefined || workspaceList.phase === 'ready')
          && Array.isArray(workspaceList.items);
        const envState = readEnvironmentsState();
        const hasReferencedEnv = workspaceList?.items?.some((item) => (
          typeof item?.defaultEnvironmentId === 'string' && item.defaultEnvironmentId !== ''
        )) === true;
        // Wait while environments snapshot is still an unhydrated empty list despite
        // workspaces referencing defaultEnvironmentId; once environment records arrive,
        // a single dangling/malformed workspace must not lock out healthy workspaces.
        const envHydrated = !envState.available || (
          envState.ready
          && (!hasReferencedEnv || envState.rawCount > 0)
        );
        return typeof services.uiWorkspace?.openWorkspace === 'function'
          && typeof services.sessions?.binding === 'function'
          && canWriteDraft
          && typeof services.workspaces?.create === 'function'
          && typeof services.workspaces?.list?.getSnapshot === 'function'
          && workspacesReady
          && envHydrated;
      }

      /** The page dispatcher: answers true only after taking the action into its queue. */
      function handle(payload) {
        if (disposed || payload === null || typeof payload !== 'object' || Array.isArray(payload)) return false;
        if (payload.action !== 'file' && payload.action !== 'folder') return false;
        if (!Array.isArray(payload.paths) || payload.paths.length === 0 || payload.paths.length > MAX_PATHS) return false;
        if (!payload.paths.every((path) => typeof path === 'string' && path !== '')) return false;
        if (payload.action === 'folder' && payload.paths.length !== 1) return false;
        if (!ready()) return false;
        const request = { action: payload.action, paths: [...payload.paths] };
        const key = keyOf(request);
        if (key === activeKey || queue.some((queued) => keyOf(queued) === key)) return true;
        queue.push(request);
        void drain();
        return true;
      }

      function dispose() {
        disposed = true;
        queue.length = 0;
        if (ui.getSnapshot().dialog !== null) ui.getSnapshot().dialog.choose('cancel');
      }

      return { handle, dispose, ready };
    }

    // §5 Overlay: conflict dialog and notices in the host's shell.overlay slot
    function useStoreSnapshot(store) {
      const [snapshot, setSnapshot] = useState(() => store.getSnapshot());
      useEffect(() => store.subscribe(() => setSnapshot(store.getSnapshot())), [store]);
      return snapshot;
    }

    const overlayRootStyle = { position: 'fixed', inset: 0, zIndex: 2147483000, pointerEvents: 'none' };
    const backdropStyle = {
      position: 'fixed', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'rgba(9, 14, 26, 0.36)', pointerEvents: 'auto', padding: '16px', boxSizing: 'border-box',
    };
    const dialogStyle = {
      width: 'min(460px, calc(100vw - 32px))', boxSizing: 'border-box', padding: '20px',
      background: 'var(--dsw-alias-bg-layer-2, #ffffff)', color: 'var(--dsw-alias-label-primary, #0E2A52)',
      border: '1px solid var(--dsw-alias-border-l4, #cbd5e1)', borderRadius: 'var(--dsw-radius-xl, 12px)',
      boxShadow: '0 12px 32px rgba(9, 14, 26, 0.18)',
    };
    const primaryButtonStyle = {
      padding: '8px 14px', borderRadius: 'var(--dsw-radius-md, 8px)', border: '1px solid transparent', cursor: 'pointer',
      background: 'var(--dsw-alias-button-primary-fill, #2563eb)', color: 'var(--dsw-alias-label-primary-foreground, #ffffff)',
    };
    const secondaryButtonStyle = {
      padding: '8px 14px', borderRadius: 'var(--dsw-radius-md, 8px)', cursor: 'pointer',
      background: 'var(--dsw-alias-bg-layer-1, #f8fafc)', color: 'var(--dsw-alias-label-primary, #0E2A52)',
      border: '1px solid var(--dsw-alias-border-l3, #cbd5e1)',
    };
    const toastStyle = {
      position: 'fixed', top: '16px', right: '16px', maxWidth: '360px', padding: '10px 12px',
      display: 'flex', alignItems: 'center', gap: '10px', pointerEvents: 'auto',
      background: 'var(--dsw-alias-bg-layer-2, #ffffff)', color: 'var(--dsw-alias-label-primary, #0E2A52)',
      border: '1px solid var(--dsw-alias-border-l4, #cbd5e1)', borderRadius: 'var(--dsw-radius-lg, 10px)',
      boxShadow: '0 8px 24px rgba(9, 14, 26, 0.16)', fontSize: '13px',
    };

    function createOverlayComponent({ store, t }) {
      return function DesktopActionOverlay() {
        const state = useStoreSnapshot(store);
        const dialog = state.dialog;
        const toast = state.toast;

        useEffect(() => {
          if (dialog === null || typeof document === 'undefined') return undefined;
          const onKeyDown = (event) => {
            if (event?.key === 'Escape') dialog.choose('cancel');
          };
          document.addEventListener('keydown', onKeyDown);
          return () => document.removeEventListener('keydown', onKeyDown);
        }, [dialog]);

        const children = [];
        if (dialog !== null) {
          children.push(h('div', { key: 'dialog-backdrop', style: backdropStyle },
            h('div', {
              role: 'dialog', 'aria-modal': 'true', 'aria-label': t('dialog.title'), style: dialogStyle,
              'data-testid': 'heluo-desktop-action-dialog',
            },
            h('div', { style: { fontSize: '16px', fontWeight: 600, marginBottom: '8px' } }, t('dialog.title')),
            h('div', { style: { fontSize: '13px', lineHeight: 1.6, marginBottom: '12px' } }, t('dialog.description')),
            h('div', { style: { fontSize: '12px', lineHeight: 1.6, marginBottom: '4px', opacity: 0.85 } },
              `${t('dialog.folderLabel')}${t('dialog.labelSeparator')}${dialog.folder}`),
            h('div', { style: { fontSize: '12px', lineHeight: 1.6, marginBottom: '16px', opacity: 0.85 } },
              `${t('dialog.workspaceLabel')}${t('dialog.labelSeparator')}${dialog.workspacePath}`),
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', justifyContent: 'flex-end' } },
              h('button', { type: 'button', style: secondaryButtonStyle, 'data-action': 'cancel', onClick: () => dialog.choose('cancel') }, t('dialog.cancel')),
              h('button', { type: 'button', style: secondaryButtonStyle, 'data-action': 'independent', onClick: () => dialog.choose('independent') }, t('dialog.independent')),
              h('button', { type: 'button', style: primaryButtonStyle, 'data-action': 'reuse', onClick: () => dialog.choose('reuse') }, t('dialog.reuse')),
            )),
          ));
        }
        if (toast !== null) {
          children.push(h('div', { key: 'toast', role: 'status', style: toastStyle, 'data-testid': 'heluo-desktop-action-toast' },
            h('span', { style: { flex: '1', minWidth: 0 } }, toast.text),
            h('button', { type: 'button', style: { ...secondaryButtonStyle, padding: '4px 8px' }, onClick: () => store.dismissToast() }, t('toast.close')),
          ));
        }
        return h('div', { style: overlayRootStyle, className: 'hda-overlay' }, ...children);
      };
    }

    // §6 Cordis client registration
    const inject = ['slots', 'locale'];

    function apply(ctx) {
      const t = typeof ctx?.locale?.bind === 'function' ? ctx.locale.bind(NS) : (key) => zh[key] ?? key;
      if (typeof ctx?.effect === 'function') {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), `${PLUGIN_ID}: labels`);
      }
      const services = { conversation: null, sessions: null, workspaces: null, uiWorkspace: null };
      if (typeof ctx?.inject === 'function') {
        ctx.inject(['conversation', 'sessions', 'workspaces', 'uiWorkspace'], (scope) => {
          services.conversation = scope.conversation ?? null;
          services.sessions = scope.sessions ?? null;
          services.workspaces = scope.workspaces ?? null;
          services.uiWorkspace = scope.uiWorkspace ?? null;
          return () => {
            services.conversation = null;
            services.sessions = null;
            services.workspaces = null;
            services.uiWorkspace = null;
          };
        });
      }
      const store = createUiStore();
      const controller = createDesktopActionController({ services, ui: store, t });
      const Overlay = createOverlayComponent({ store, t });
      if (typeof ctx?.slots?.inject === 'function') {
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'heluo-desktop-actions' }, Overlay));
      }
      const dispatch = (payload) => controller.handle(payload);
      window.__heluoDesktopAction = dispatch;
      if (typeof ctx?.effect === 'function') {
        ctx.effect(() => () => {
          controller.dispose();
          if (window.__heluoDesktopAction === dispatch) delete window.__heluoDesktopAction;
        }, `${PLUGIN_ID}: dispatcher`);
      }
    }

    return {
      name: 'forge-desktop-actions',
      PLUGIN_ID,
      NS,
      inject,
      apply,
      formatFileMention,
      pathInside,
      stripTrailingSlashes,
      createUiStore,
      createDesktopActionController,
      createOverlayComponent,
    };
  },
});
