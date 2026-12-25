/**
 * RDP 业务需求文档落库全链路（授权文件夹树查询 + 上传 + 实体 55 建档 + EIO3/Socket.IO v2 `/doc` 解析 + 自动发版）。
 *
 * 严格约束：
 *   1. 本模块所有写操作（upload / saveDoc / parse / saveVer）仅供工作台同源 HTTP 路由在用户显式点击确认后触发，
 *      严禁注册为大模型自主调用的工具；
 *   2. 零第三方依赖：基于 Node 内置 `node:crypto` 与原生 `WebSocket` 实现 Engine.IO v3 + Socket.IO v2 (`/doc`) 协议，
 *      绝不引入过时的 `socket.io-client@2` 供应链包；
 *   3. 在线编辑器 `rid` 加密密钥严禁硬编码进仓库，统一从 `GET /aic/api/workbench/doc-brand-profile` 动态读取，
 *      未配置时平滑降级为标准只读文档链接并提供 `docId` 复制。
 */
import { Buffer } from 'node:buffer';
import { createCipheriv, randomBytes } from 'node:crypto';
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';

const DEFAULT_PARSE_TIMEOUT_MS = 120 * 1000;
const MIN_PARSE_TIMEOUT_MS = 5 * 1000;
const MAX_PARSE_TIMEOUT_MS = 300 * 1000;
const RDP_ENTITY_ID_DOC = 55;
const RDP_BUSINESS_REQ_IDOC_TYPE = '1';

function normalizeFolderNode(raw, depth = 0) {
  if (!raw || typeof raw !== 'object' || depth > 16) return null;
  const id = String(raw.id ?? raw.iid ?? '').trim();
  const name = String(raw.name ?? raw.sname ?? '').trim();
  if (!id || !name) return null;
  const path = String(raw.path ?? name).trim() || name;
  const useAuth = Number(raw.useAuth ?? 0);
  const rawChildren = Array.isArray(raw.childFolders)
    ? raw.childFolders
    : (Array.isArray(raw.children) ? raw.children : []);
  const children = rawChildren
    .map((child) => normalizeFolderNode(child, depth + 1))
    .filter(Boolean);
  return {
    id,
    name,
    path,
    useAuth,
    selectable: useAuth === 2,
    children,
  };
}

/**
 * 将 `GET /rdp/vpgatway/vrmprovider/vrm/documentfolder/getFolderTreeData?authTree=true`
 * 响应体规范化为前端树组件可直接渲染的授权文件夹树。
 *
 * @param {unknown} rawResponse
 */
export function normalizeFolderTreeResponse(rawResponse) {
  const payload = rawResponse && typeof rawResponse === 'object' ? rawResponse : {};
  const resultList = payload?.data?.resultList ?? payload?.resultList ?? null;
  const rawRoots = Array.isArray(resultList)
    ? resultList
    : (resultList && typeof resultList === 'object' ? [resultList] : []);
  const roots = rawRoots.map((item) => normalizeFolderNode(item, 0)).filter(Boolean);

  let selectableCount = 0;
  let preferredBizFolder = null;
  let firstNonRootSelectable = null;
  let firstSelectable = null;
  const walk = (nodes) => {
    for (const node of nodes) {
      if (node.selectable) {
        selectableCount += 1;
        const item = { id: node.id, name: node.name, path: node.path };
        if (!firstSelectable) firstSelectable = item;
        if (!firstNonRootSelectable && node.id !== '0') firstNonRootSelectable = item;
        if (!preferredBizFolder && (node.path === '/业务需求文档' || node.path === '业务需求文档' || node.name === '业务需求文档')) {
          preferredBizFolder = item;
        }
      }
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(roots);

  return {
    roots,
    selectableCount,
    defaultFolder: preferredBizFolder ?? firstNonRootSelectable ?? firstSelectable,
  };
}

/**
 * 校验并构造 RDP 在线编辑器链接（`vpword/index.html#/?rid=...`）。
 * 当企业档案未下发 `ridAesKey` 时平滑降级返回只读查看链接。
 *
 * @param {{
 *   apiBaseUrl: string,
 *   docId: string,
 *   ridAesKey?: string,
 *   busSceneCode?: string,
 *   fallbackUrl?: string,
 * }} options
 */
export function buildRdpEditorLink({
  apiBaseUrl,
  docId,
  ridAesKey = '',
  busSceneCode = 'brdoc_edit',
  fallbackUrl = '',
}) {
  const cleanDocId = String(docId ?? '').trim();
  const cleanFallback = String(fallbackUrl ?? '').trim();
  const cleanKey = String(ridAesKey ?? '').trim();
  if (!cleanDocId || !cleanKey) {
    return {
      editorUrl: cleanFallback,
      fallbackUrl: cleanFallback,
      editorLinkMode: 'fallback',
    };
  }

  let origin = '';
  try {
    origin = new URL(String(apiBaseUrl ?? '').trim()).origin;
  } catch {
    return {
      editorUrl: cleanFallback,
      fallbackUrl: cleanFallback,
      editorLinkMode: 'fallback',
    };
  }

  const keyBuf = Buffer.from(cleanKey, 'utf8');
  const alg = keyBuf.length === 16
    ? 'aes-128-ecb'
    : (keyBuf.length === 24 ? 'aes-192-ecb' : (keyBuf.length === 32 ? 'aes-256-ecb' : ''));
  if (!alg) {
    return {
      editorUrl: cleanFallback,
      fallbackUrl: cleanFallback,
      editorLinkMode: 'fallback',
    };
  }

  // 对齐 RDP 前端 packageParam 混淆形态
  const rnd = randomBytes(8).toString('hex');
  const payload = {
    [`.${rnd.slice(0, 5)}`]: rnd.slice(1, 7),
    docId: cleanDocId,
    [rnd.slice(2, 8)]: rnd.slice(3, 9),
    busSceneCode,
    [`XYZW${rnd.slice(4, 10)}`]: rnd.slice(5, 11),
  };

  const cipher = createCipheriv(alg, keyBuf, null);
  cipher.setAutoPadding(true);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]).toString('base64');

  return {
    editorUrl: `${origin}/rdp/vpword/index.html#/?rid=${encodeURIComponent(encrypted)}`,
    fallbackUrl: cleanFallback,
    editorLinkMode: 'rid',
  };
}

/**
 * 解析 Socket.IO v2 数据帧（支持 `/doc` 命名空间、ackId 与 JSON 载荷）。
 *
 * @param {string} raw
 */
export function parseSocketIoV2Packet(raw) {
  const text = String(raw ?? '');
  if (!text) return null;
  const eioType = text[0];
  if (eioType === '0') {
    try {
      return { eioType: 'open', data: JSON.parse(text.slice(1)) };
    } catch {
      return { eioType: 'open', data: {} };
    }
  }
  if (eioType === '2') return { eioType: 'ping' };
  if (eioType === '3') return { eioType: 'pong' };
  if (eioType === '1') return { eioType: 'close' };
  if (eioType !== '4') return { eioType: 'other', raw: text };

  const sioType = text[1] ?? '';
  let rest = text.slice(2);
  let nsp = '/';
  if (rest.startsWith('/')) {
    const commaIdx = rest.indexOf(',');
    if (commaIdx === -1) {
      nsp = rest;
      rest = '';
    } else {
      nsp = rest.slice(0, commaIdx);
      rest = rest.slice(commaIdx + 1);
    }
  }

  let ackId = null;
  const ackMatch = /^(\d+)/u.exec(rest);
  if (ackMatch) {
    ackId = Number(ackMatch[1]);
    rest = rest.slice(ackMatch[1].length);
  }

  let data = null;
  if (rest.trim() !== '') {
    try {
      data = JSON.parse(rest);
    } catch {
      data = rest;
    }
  }

  return { eioType: 'message', sioType, nsp, ackId, data };
}

/**
 * 构造 RDP Engine.IO v3 WebSocket 连接 URL。
 *
 * @param {{ apiBaseUrl: string, tk: string, wsPath?: string }} options
 */
export function buildRdpSocketWsUrl({ apiBaseUrl, tk, wsPath = '/rdp/socket.io' }) {
  const parsed = new URL(String(apiBaseUrl ?? '').trim());
  const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  const cleanPath = wsPath.endsWith('/') ? wsPath : `${wsPath}/`;
  const url = new URL(`${wsProto}//${parsed.host}${cleanPath}`);
  url.searchParams.set('EIO', '3');
  url.searchParams.set('transport', 'websocket');
  url.searchParams.set('token', String(tk ?? '').trim());
  url.searchParams.set('t', `${Date.now().toString(36)}0`);
  return url.toString();
}

/**
 * 通过零依赖 Engine.IO v3 + Socket.IO v2 (`/doc` 命名空间) 触发并等待 RDP 文档解析完成。
 *
 * 协议时序（与 `vrmfront` `ParseDocModal` 100% 对齐）：
 *   1. 建立 WebSocket 连接 `/rdp/socket.io/?EIO=3&transport=websocket&token=<_tk>`；
 *   2. 收到 EIO OPEN (`0{...}`) 后启动心跳；收到根命名空间 `40` 后发送 `40/doc,` 加入 `/doc`；
 *   3. 收到 `40/doc` 就绪后发送 `42/doc,0["doc check status","<docId>"]`；
 *   4. 收到 ack `43/doc,0[code,msg,status]`：
 *      - `VP0*` → 发送 `42/doc,["doc parse","<docId>"]` 启动解析；
 *      - `VP2*` 且 `status==='2'` → 文档已解析直接成功；
 *      - `VP2*` 且 `status==='1'` → 正在解析中，返回可重试提示；
 *      - `VP3*` → 报错终止；
 *   5. 持续监听 `doc process start/percent/msg/end/errMsg`、`doc parse error`、`doc exception alert`。
 *
 * @param {{
 *   apiBaseUrl: string,
 *   tk: string,
 *   docId: string,
 *   wsPath?: string,
 *   WebSocketImpl?: typeof WebSocket,
 *   onProgress?: (info: { percent?: number, message?: string, alert?: string }) => void,
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 * }} options
 */
export function parseRdpDocViaSocket({
  apiBaseUrl,
  tk,
  docId,
  wsPath = '/rdp/socket.io',
  WebSocketImpl = globalThis.WebSocket,
  onProgress,
  timeoutMs = DEFAULT_PARSE_TIMEOUT_MS,
  signal,
}) {
  const cleanDocId = String(docId ?? '').trim();
  if (!cleanDocId) {
    return Promise.reject(new WorkbenchError(ERROR_CODES.BAD_REQUEST, '解析 RDP 文档缺少 docId'));
  }
  if (typeof WebSocketImpl !== 'function') {
    return Promise.reject(new WorkbenchError(ERROR_CODES.UNAVAILABLE, '当前 Node 运行时不支持 WebSocket 客户端'));
  }

  const effectiveTimeout = Math.min(
    MAX_PARSE_TIMEOUT_MS,
    Math.max(MIN_PARSE_TIMEOUT_MS, Number(timeoutMs) || DEFAULT_PARSE_TIMEOUT_MS),
  );
  const wsUrl = buildRdpSocketWsUrl({ apiBaseUrl, tk, wsPath });

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, 'RDP 文档解析已被取消'));
      return;
    }

    let settled = false;
    let joinedDocNsp = false;
    let checkSent = false;
    let pingTimer = null;
    let lastPercent = 0;
    let lastMessage = '';
    const alerts = [];

    const ws = new WebSocketImpl(wsUrl);

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      try {
        if (ws.readyState === 0 || ws.readyState === 1) {
          ws.close();
        }
      } catch {
        // ignore close errors
      }
    };

    const finishOk = (extra = {}) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        ok: true,
        docId: cleanDocId,
        percent: 100,
        message: lastMessage || '文档解析完成',
        alerts,
        ...extra,
      });
    };

    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof WorkbenchError ? err : new WorkbenchError(
        ERROR_CODES.UNAVAILABLE,
        String(err?.message ?? err ?? 'RDP 文档解析失败'),
        { upstream: 'rdp-socket', retryable: true, cause: err },
      ));
    };

    const onAbort = () => {
      finishErr(new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, 'RDP 文档解析已被调用方取消', {
        upstream: 'rdp-socket',
        retryable: false,
      }));
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timeoutTimer = setTimeout(() => {
      finishErr(new WorkbenchError(
        ERROR_CODES.UNAVAILABLE,
        `RDP 文档解析超时（当前进度 ${lastPercent}%），文档已建档，可稍后在 RDP 查看解析状态`,
        { upstream: 'rdp-socket', retryable: true },
      ));
    }, effectiveTimeout);
    timeoutTimer.unref?.();

    const safeSend = (frame) => {
      try {
        ws.send(frame);
      } catch (err) {
        finishErr(new WorkbenchError(ERROR_CODES.UNAVAILABLE, '发送 RDP 解析指令失败', {
          upstream: 'rdp-socket',
          retryable: true,
          cause: err,
        }));
      }
    };

    const sendDocCheckStatus = () => {
      if (checkSent) return;
      checkSent = true;
      safeSend(`42/doc,0${JSON.stringify(['doc check status', cleanDocId])}`);
    };

    const handleFrame = (rawData) => {
      const text = typeof rawData === 'string'
        ? rawData
        : (Buffer.isBuffer(rawData) ? rawData.toString('utf8') : String(rawData ?? ''));
      const pkt = parseSocketIoV2Packet(text);
      if (!pkt) return;

      if (pkt.eioType === 'open') {
        const interval = Number(pkt.data?.pingInterval);
        if (Number.isFinite(interval) && interval >= 3000) {
          pingTimer = setInterval(() => {
            if (!settled && ws.readyState === 1) {
              try { ws.send('2'); } catch { /* ignore */ }
            }
          }, Math.min(interval, 60000));
          pingTimer.unref?.();
        }
        return;
      }

      if (pkt.eioType === 'ping') {
        safeSend('3');
        return;
      }

      if (pkt.eioType === 'close') {
        if (!settled) {
          finishErr(new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'RDP 解析连接被服务端提前关闭', {
            upstream: 'rdp-socket',
            retryable: true,
          }));
        }
        return;
      }

      if (pkt.eioType !== 'message') return;

      // Socket.IO CONNECT
      if (pkt.sioType === '0') {
        if (pkt.nsp === '/doc') {
          joinedDocNsp = true;
          sendDocCheckStatus();
        } else if (!joinedDocNsp) {
          safeSend('40/doc,');
        }
        return;
      }

      // Socket.IO ERROR
      if (pkt.sioType === '4') {
        const errMsg = typeof pkt.data === 'string' ? pkt.data : 'RDP 解析服务拒绝连接';
        finishErr(new WorkbenchError(ERROR_CODES.UNAVAILABLE, errMsg, {
          upstream: 'rdp-socket',
          retryable: false,
        }));
        return;
      }

      // Socket.IO ACK (43/doc,0[code, msg, status])
      if (pkt.sioType === '3' && pkt.nsp === '/doc' && pkt.ackId === 0) {
        const args = Array.isArray(pkt.data) ? pkt.data : [];
        const code = String(args[0] ?? '');
        const msg = String(args[1] ?? '');
        const status = String(args[2] ?? '');
        const matched = /^VP(\d)/u.exec(code);
        const digit = matched ? matched[1] : null;
        if (digit === '0') {
          onProgress?.({ percent: 5, message: '已触发 RDP 文档解析...' });
          safeSend(`42/doc,${JSON.stringify(['doc parse', cleanDocId])}`);
        } else if (digit === '2') {
          if (status === '2') {
            lastPercent = 100;
            lastMessage = msg || '文档已解析完成';
            onProgress?.({ percent: 100, message: lastMessage });
            finishOk({ alreadyParsed: true });
          } else if (status === '1') {
            finishErr(new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '当前文档正在解析中，请稍后刷新查看', {
              upstream: 'rdp-socket',
              retryable: true,
            }));
          } else {
            finishErr(new WorkbenchError(ERROR_CODES.UNAVAILABLE, `RDP 解析警告：${msg || code}`, {
              upstream: 'rdp-socket',
              retryable: false,
            }));
          }
        } else {
          finishErr(new WorkbenchError(ERROR_CODES.UNAVAILABLE, `RDP 文档解析检查异常：${msg || code || '未知错误'}`, {
            upstream: 'rdp-socket',
            retryable: false,
          }));
        }
        return;
      }

      // Socket.IO EVENT (42/doc,["eventName", ...args])
      if (pkt.sioType === '2' && pkt.nsp === '/doc' && Array.isArray(pkt.data) && pkt.data.length > 0) {
        const eventName = String(pkt.data[0] ?? '');
        const arg1 = pkt.data[1];
        const arg2 = pkt.data[2];
        if (eventName === 'doc process start' || eventName === 'doc process msg') {
          lastMessage = String(arg2 ?? arg1 ?? '').trim() || '正在解析文档结构...';
          onProgress?.({ percent: lastPercent, message: lastMessage });
        } else if (eventName === 'doc process percent') {
          const pct = Number(arg2 ?? arg1);
          if (Number.isFinite(pct)) {
            lastPercent = Math.max(0, Math.min(100, Math.round(pct)));
            onProgress?.({ percent: lastPercent, message: lastMessage || `正在解析文档（${lastPercent}%）` });
          }
        } else if (eventName === 'doc exception alert') {
          const alertText = String(arg2 ?? arg1 ?? '').trim();
          if (alertText) {
            alerts.push(alertText);
            onProgress?.({ percent: lastPercent, message: lastMessage, alert: alertText });
          }
        } else if (eventName === 'doc process end') {
          lastPercent = 100;
          lastMessage = String(arg2 ?? arg1 ?? '').trim() || '文档解析完成';
          onProgress?.({ percent: 100, message: lastMessage });
          finishOk();
        } else if (eventName === 'doc process errMsg' || eventName === 'doc parse error') {
          const errDetail = String(arg2 ?? arg1 ?? '').trim() || '文档解析失败';
          finishErr(new WorkbenchError(ERROR_CODES.UNAVAILABLE, `RDP 文档解析失败：${errDetail}`, {
            upstream: 'rdp-socket',
            retryable: false,
          }));
        }
      }
    };

    ws.addEventListener('message', (event) => {
      handleFrame(event?.data);
    });
    ws.addEventListener('error', (event) => {
      finishErr(new WorkbenchError(
        ERROR_CODES.UNAVAILABLE,
        `无法连接 RDP 解析服务（WebSocket 错误：${event?.message || '连接中断'}）`,
        { upstream: 'rdp-socket', retryable: true },
      ));
    });
    ws.addEventListener('close', () => {
      if (!settled) {
        finishErr(new WorkbenchError(
          ERROR_CODES.UNAVAILABLE,
          `RDP 解析 WebSocket 连接中断（已完成 ${lastPercent}%）`,
          { upstream: 'rdp-socket', retryable: true },
        ));
      }
    });
  });
}

function assertRdpSuccess(res, stepName) {
  if (!res || typeof res !== 'object') {
    throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, `RDP ${stepName} 返回空响应`, {
      upstream: 'rmp-api',
    });
  }
  if (res.status !== undefined && Number(res.status) !== 200) {
    throw new WorkbenchError(
      ERROR_CODES.UNAVAILABLE,
      `RDP ${stepName} 失败：${String(res.msg ?? `status=${res.status}`)}`,
      { upstream: 'rmp-api', retryable: false },
    );
  }
}

/**
 * 创建 RDP 落库编排服务（仅由工作台同源 HTTP 路由在用户显式确认后调用）。
 *
 * @param {{
 *   runtime: object,
 *   getRmpClient: () => object,
 *   readDeliveryBinary: (deliveryId: string) => { buffer: Buffer, fileName: string, contentType: string },
 *   WebSocketImpl?: typeof WebSocket,
 *   parseTimeoutMs?: number,
 *   logger?: Function,
 * }} options
 */
export function createRdpLandingService({
  runtime,
  getRmpClient,
  readDeliveryBinary,
  WebSocketImpl,
  parseTimeoutMs = DEFAULT_PARSE_TIMEOUT_MS,
  logger,
}) {
  const rmp = () => {
    const client = typeof getRmpClient === 'function' ? getRmpClient() : getRmpClient;
    if (!client || typeof client.getFolderTreeData !== 'function') {
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'rmp-api' });
    }
    return client;
  };

  async function listFolders({ signal } = {}) {
    runtime.assertActive();
    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const raw = await rmp().getFolderTreeData({
      sessionKey: authState.sessionKey,
      authTree: true,
      signal,
    });
    assertRdpSuccess(raw, '查询授权文件夹树');
    const normalized = normalizeFolderTreeResponse(raw);
    return {
      ok: true,
      ...normalized,
    };
  }

  /**
   * 执行 4 步业务需求落库流水：upload → saveDoc(55) → Socket.IO 解析 → saveVer(0.0.1)。
   *
   * @param {{
   *   deliveryId: string,
   *   sname: string,
   *   rfolder: string,
   *   rbelongSys?: string,
   *   onStepUpdate?: (snapshot: object) => void,
   *   signal?: AbortSignal,
   * }} input
   */
  async function landBusinessRequirementDoc({
    deliveryId,
    sname,
    rfolder,
    rbelongSys = '',
    onStepUpdate,
    signal,
  } = {}) {
    runtime.assertActive();
    const cleanDeliveryId = String(deliveryId ?? '').trim();
    const cleanSname = String(sname ?? '').replace(/[\r\n]+/gu, ' ').trim();
    const cleanRfolder = String(rfolder ?? '').trim();
    if (!cleanDeliveryId) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请先生成高保真 Word 交付文档后再落库 RDP');
    }
    if (!cleanSname || cleanSname.length > 200) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请填写有效的 RDP 文档名称（1-200 字符）');
    }
    if (!cleanRfolder) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '请选择有写权限的 RDP 所属文件夹');
    }

    const authState = await runtime.resolveAuthSession({ allowSignedOut: false });
    const bin = readDeliveryBinary(cleanDeliveryId);
    const client = rmp();
    const startedAtMs = Date.now();

    const steps = [
      { key: 'upload', label: '上传高保真 Word 至 RDP', status: 'pending', percent: 0, detail: '', durationMs: 0 },
      { key: 'saveDoc', label: '创建业务需求文档（实体 55）', status: 'pending', percent: 0, detail: '', durationMs: 0 },
      { key: 'parse', label: 'RDP 服务端文档解析', status: 'pending', percent: 0, detail: '', durationMs: 0 },
      { key: 'saveVer', label: '自动发布初始版本（0.1.0）', status: 'pending', percent: 0, detail: '', durationMs: 0 },
    ];

    const emit = (status, currentStep, result = null, error = '') => {
      onStepUpdate?.({
        status,
        currentStep,
        startedAtMs,
        updatedAtMs: Date.now(),
        steps: steps.map((s) => ({ ...s })),
        result,
        error,
      });
    };

    const runStep = async (idx, fn) => {
      const step = steps[idx];
      const t0 = Date.now();
      step.status = 'running';
      step.percent = Math.max(step.percent, 10);
      emit('running', step.key);
      try {
        const out = await fn(step);
        step.status = 'done';
        step.percent = 100;
        step.durationMs = Date.now() - t0;
        emit('running', step.key);
        return out;
      } catch (err) {
        step.status = 'error';
        step.durationMs = Date.now() - t0;
        step.detail = String(err?.message ?? '执行失败');
        emit('error', step.key, null, step.detail);
        throw err;
      }
    };

    // 第 1 步：上传 .docx（复用 rmp-sso 统一的 uploadDocFile 契约）
    const uploadData = await runStep(0, async (step) => {
      step.detail = `正在上传 ${bin.fileName}...`;
      emit('running', step.key);
      const res = await client.uploadDocFile({
        sessionKey: authState.sessionKey,
        fileBuffer: bin.buffer,
        fileName: bin.fileName,
        mimeType: bin.contentType,
        signal,
      });
      assertRdpSuccess(res, '上传文档');
      const fileid = String(res?.data?.fileid ?? '').trim();
      if (!fileid) {
        throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'RDP 上传响应缺少 fileid', {
          upstream: 'rmp-api',
        });
      }
      const fileLabel = String(res?.data?.filename ?? res?.data?.sname ?? bin.fileName).trim() || bin.fileName;
      step.detail = `已上传（fileid: ${fileid}）`;
      return { fileid, fileLabel };
    });

    // 第 2 步：保存实体 55 业务需求文档（复用 rmp-sso 统一的 saveDoc 契约）
    const saveData = await runStep(1, async (step) => {
      step.detail = `正在创建文档《${cleanSname}》...`;
      emit('running', step.key);
      const res = await client.saveDoc({
        sessionKey: authState.sessionKey,
        entityid: String(RDP_ENTITY_ID_DOC),
        viewcode: 'all',
        sparam: {
          sname: cleanSname,
          file: uploadData.fileid,
          file_label: uploadData.fileLabel,
          ai_doc_flag: '1',
          rbelong_sys: String(rbelongSys ?? ''),
          rfolder: cleanRfolder,
          icreate_type: '3',
          idoc_type: RDP_BUSINESS_REQ_IDOC_TYPE,
        },
        signal,
      });
      assertRdpSuccess(res, '创建文档');
      const reqDocId = String(res?.data?.iid ?? '').trim();
      const docId = String(res?.data?.docId ?? '').trim();
      if (!reqDocId || !docId) {
        throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'RDP saveDoc 响应缺少 iid 或 docId', {
          upstream: 'rmp-api',
        });
      }
      step.detail = `建档成功（docId: ${docId}）`;
      return { reqDocId, docId };
    });

    // 第 3 步：Socket.IO v2 (/doc) 触发并等待解析
    const parseData = await runStep(2, async (step) => {
      step.detail = '正在连接 RDP 解析服务...';
      emit('running', step.key);
      const tk = await client.exchangeTk({
        sessionKey: authState.sessionKey,
        signal,
      });
      const out = await parseRdpDocViaSocket({
        apiBaseUrl: runtime.apiBaseUrl,
        tk,
        docId: saveData.docId,
        WebSocketImpl,
        timeoutMs: parseTimeoutMs,
        signal,
        onProgress: ({ percent, message, alert }) => {
          if (Number.isFinite(percent)) step.percent = percent;
          if (message) step.detail = message;
          if (alert) step.detail = `${step.detail ? `${step.detail}；` : ''}提示：${alert}`;
          emit('running', step.key);
        },
      });
      step.detail = out.alreadyParsed ? '文档已完成解析' : (out.message || '文档解析完成');
      return out;
    });

    // 第 4 步：自动发版（verType=4, distributeType=4 → 0.1.0 递增规则）
    const publishedVer = await runStep(3, async (step) => {
      step.detail = '正在发布初始版本...';
      emit('running', step.key);
      const res = await client.saveRequirementDocVersion({
        sessionKey: authState.sessionKey,
        docId: saveData.docId,
        reqDocId: saveData.reqDocId,
        verType: 4,
        docverdescr: '',
        distributeType: 4,
        signal,
      });
      assertRdpSuccess(res, '自动发版');
      const resolvedVer = String(res?.data?.slast_pub_version ?? res?.data?.version ?? '').trim() || '0.1.0';
      const verDocId = String(res?.data?.Ver_docId ?? '').trim();
      step.detail = `已发布版本 ${resolvedVer}`;
      return { version: resolvedVer, verDocId };
    });

    // 动态读取企业品牌档案中的可选 ridAesKey，组装在线编辑器直达或平滑降级链接
    const brandProfile = await runtime.loadBrandProfile?.({ signal }).catch(() => null);
    const fallbackUrl = runtime.portalLinks?.rmpDocUrl?.(saveData.docId) || '';
    const linkInfo = buildRdpEditorLink({
      apiBaseUrl: runtime.apiBaseUrl,
      docId: saveData.docId,
      ridAesKey: brandProfile?.rdpEditor?.ridAesKey || '',
      busSceneCode: 'brdoc_edit',
      fallbackUrl,
    });

    const result = {
      docId: saveData.docId,
      reqDocId: saveData.reqDocId,
      verDocId: publishedVer.verDocId,
      fileid: uploadData.fileid,
      sname: cleanSname,
      rfolder: cleanRfolder,
      version: publishedVer.version,
      editorUrl: linkInfo.editorUrl,
      fallbackUrl: linkInfo.fallbackUrl,
      editorLinkMode: linkInfo.editorLinkMode,
      parseAlerts: parseData.alerts ?? [],
      totalDurationMs: Date.now() - startedAtMs,
    };

    emit('done', 'saveVer', result, '');
    logger?.('workbench.rdp.landed', {
      editorLinkMode: result.editorLinkMode,
      totalDurationMs: result.totalDurationMs,
      alertCount: result.parseAlerts.length,
    });

    return {
      ok: true,
      landing: {
        status: 'done',
        currentStep: 'saveVer',
        startedAtMs,
        updatedAtMs: Date.now(),
        steps: steps.map((s) => ({ ...s })),
        result,
        error: '',
      },
    };
  }

  return Object.freeze({
    listFolders,
    landBusinessRequirementDoc,
  });
}
