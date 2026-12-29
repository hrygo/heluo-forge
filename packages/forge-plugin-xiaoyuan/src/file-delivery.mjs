import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { ChannelError } from './errors.mjs';
import { OUTCOME, populated } from './protocol.mjs';
import { DELIVER_FILE_TOOL_SPEC } from './resident-context.mjs';

const OUTPUT = {
  type: 'object',
  properties: {
    uploaded: { type: 'boolean' },
    display: { type: 'string' },
    url: { type: 'string' },
  },
  required: ['uploaded', 'display', 'url'], additionalProperties: false,
};
const UNREADABLE = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP', 'EISDIR', 'ENAMETOOLONG']);
const CLOUD_STAGES = new Map([
  ['account', '读取云文档账号'], ['folder', '准备云文档中转目录'],
  ['request_upload', '申请上传'], ['upload', '传输文件'],
  ['commit_upload', '提交上传'], ['file_link', '获取查看链接'],
]);
const CLOUD_ERRORS = new Map([
  ['IAM_REQUIRED', '请先登录企业账号，再交付文件。'],
  ['CONFIRM_REQUIRED', '文件已完成预检，等待确认上传。'],
  ['NAME_CONFLICT', '个人云盘已有同名文件，未覆盖。请更改文件名，或在云文档上传时选择如何处理同名文件。'],
  ['LISTING_TRUNCATED', '个人云盘目录过大，无法确认是否有同名文件，未上传。'],
  ['PROTECTED_FILE', '受保护的文件不能上传到云文档。'],
  ['FILE_TOO_LARGE', '文件超过云文档上传上限，请压缩或拆分后再试。'],
  ['CONFIG_REQUIRED', '云文档服务尚未配置，请联系管理员。'],
  ['INTERNAL', '云文档插件发生内部错误，请查看 DSH Host 日志。'],
  ['DISABLED', '云文档插件尚未启用。'],
  ['SERVICE_ADDRESS_REQUIRED', '请先保存云文档服务地址。'],
  ['CREDENTIALS_UNAVAILABLE', '无法读取云文档应用凭据。'],
  ['WPS_AUTH_REQUIRED', [
    '发送文件需要云文档授权',
    '',
    '文件已生成并保存在电脑上。为了让你在手机上查看和下载文件，小原需要将文件上传到你的个人云盘。',
    '',
    '请在绑定的电脑上完成以下操作',
    '1. 打开小原 Work → 设置 → 云文档。',
    '2. 点击「云文档授权」或「重新授权」。',
    '3. 看到「已连接」后，回到这里告诉我“重新发送文件”即可。',
  ].join('\n')],
  ['AUTHORIZING', '请先在浏览器完成云文档授权。'],
  ['PERSONAL_DRIVE_UNAVAILABLE', '找不到当前账号的个人云盘。'],
  ['FOLDER_REQUIRED', '云文档中转目录尚未就绪。'],
  ['FOLDER_FORBIDDEN', '当前账号没有云文档上传权限。'],
  ['INVALID_FILE', '请选择工作区内可读取的普通文件。'],
  ['UPLOAD_TARGET_INVALID', '上传地址超出配置范围，请核对云文档设置中的文件服务地址。'],
  ['UPLOAD_UNSUPPORTED', '云文档返回了暂不支持的上传方式。'],
  ['UPLOAD_TIMEOUT', '文件传输超时。'],
  ['LINK_UNAVAILABLE', '云端文件已提交，但没有可用的查看链接。'],
  ['CLI_TIMEOUT', '云文档接口请求超时。'],
  ['CLI_UNAVAILABLE', '当前 DSH 无法加载云文档上传组件。'],
  ['WPS_REQUEST_FAILED', '云文档接口请求失败。'],
  ['WPS_RESPONSE_INVALID', '云文档返回了无法识别的响应。'],
  ['UPLOAD_FAILED', '未能将文件传输到云文档。'],
  ['CANCELLED', '云文档上传已取消。'],
]);

export function createCloudPublisher(getCloudDocs) {
  return async (file) => {
    const cloudDocs = getCloudDocs();
    if (typeof cloudDocs?.publish !== 'function') {
      throw new ChannelError('FILE_DELIVERY_FAILED', { message: '当前 DSH 未加载云文档插件。' });
    }
    const result = await cloudDocs.publish(file);
    if (result?.ok === true) return result.file;
    const { operation, httpStatus, upstreamCode } = result?.apiDiagnostic ?? {};
    const stage = CLOUD_STAGES.get(operation);
    const reason = CLOUD_ERRORS.get(result?.code) ?? '云文档交付失败，请查看 DSH Host 日志。';
    const diagnostic = [
      stage && stage + '失败',
      Number.isInteger(httpStatus) && httpStatus >= 300 && httpStatus <= 599 && 'HTTP ' + httpStatus,
      typeof upstreamCode === 'string' && /^[1-9]\d{0,9}$/u.test(upstreamCode) && '错误码 ' + upstreamCode,
    ].filter(Boolean).join('，');
    throw new ChannelError('FILE_DELIVERY_FAILED', { message: diagnostic ? diagnostic + '。' + reason : reason });
  };
}

async function workspaceFile(root, path) {
  if (!populated(root) || !populated(path) || /[\u0000-\u001f\u007f]/u.test(path)) {
    throw new ChannelError('FILE_DELIVERY_INVALID');
  }
  try {
    const directory = await realpath(root);
    const local = resolve(directory, path);
    if (!(await lstat(local)).isFile()) throw new ChannelError('FILE_DELIVERY_INVALID');
    const candidate = await realpath(local);
    const name = relative(directory, candidate);
    if (name && name !== '..' && !isAbsolute(name) && !name.startsWith(`..${sep}`)) return candidate;
  } catch (error) {
    if (!UNREADABLE.has(error.code)) throw error;
  }
  throw new ChannelError('FILE_DELIVERY_INVALID');
}

function receivedLink(value) {
  if (!populated(value) || value.length > 4096 || !/^https?:\/\//iu.test(value) || !URL.canParse(value)) {
    throw new ChannelError('FILE_DELIVERY_FAILED');
  }
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new ChannelError('FILE_DELIVERY_FAILED');
  }
  return url.href;
}

function deliveredFile(file) {
  if (!populated(file?.display) || /[\u0000-\u001f\u007f]/u.test(file.display)) {
    throw new ChannelError('FILE_DELIVERY_FAILED');
  }
  if (!populated(file.url)) {
    throw new ChannelError('FILE_DELIVERY_FAILED', { message: CLOUD_ERRORS.get('LINK_UNAVAILABLE') });
  }
  return { display: file.display, url: receivedLink(file.url) };
}

export function createFileDelivery({ publish, report }) {
  const scopes = new Map();

  async function deliver(root, path, signal) {
    try {
      signal.throwIfAborted();
      const file = await publish({ root, path, signal });
      signal.throwIfAborted();
      return deliveredFile(file);
    } catch (cause) {
      signal.throwIfAborted();
      const error = cause instanceof ChannelError ? cause : new ChannelError('FILE_DELIVERY_INTERNAL', { cause });
      report(error);
      throw error;
    }
  }

  function install(agent) {
    const { tools, systemPrompt } = agent.ctx ?? {};
    if (typeof tools?.register !== 'function' || typeof systemPrompt?.section !== 'function') {
      report(new ChannelError('FILE_DELIVERY_DENIED'));
      return undefined;
    }
    const scope = { active: undefined };
    const unregister = tools.register({
      name: DELIVER_FILE_TOOL_SPEC.name, description: DELIVER_FILE_TOOL_SPEC.description, parameters: DELIVER_FILE_TOOL_SPEC.parameters,
      output: {
        schema: OUTPUT,
        render: (_args, { display, url }) => [{
          type: 'text', text: `文件「${display}」已上传，最终回复会附上文件卡片。\n${url}`,
        }],
      },
      async execute(args, execution) {
        const turn = scope.active;
        if (!turn || execution.agent !== agent || !await turn.authorize()) throw new ChannelError('FILE_DELIVERY_DENIED');
        const path = await workspaceFile(turn.root, args?.path);
        const saved = await turn.savedFor(args.path, path);
        const signal = AbortSignal.any([execution.signal, turn.signal]);
        signal.throwIfAborted();
        if (scope.active !== turn) throw new ChannelError('FILE_DELIVERY_DENIED');
        if (!turn.uploads.has(path)) {
          if (turn.uploads.size === 0) turn.mark();
          turn.uploads.set(path, saved ?? deliver(turn.root, path, signal));
        }
        const { display, url } = await turn.uploads.get(path);
        signal.throwIfAborted();
        return { uploaded: true, display, url };
      },
    });
    try {
      const removePrompt = systemPrompt.section({
        name: 'heluo-xiaoyuan-file-delivery', order: 650,
        text: () => scope.active
          ? '用户要求生成或发送文件时，将成品保存到工作区，回复前逐一调用 deliver_file。已用 forge_docs_upload 上传的成品会自动生成文件卡片，无需再次上传。同名冲突先请用户选择，工具失败时说明原因。'
          : '',
      });
      scope.dispose = () => { removePrompt(); unregister(); };
    } catch (error) {
      unregister();
      throw error;
    }
    scopes.set(agent, scope);
    return scope;
  }

  function begin(agent, { root, authorize, mark, signal }) {
    const scope = scopes.get(agent) ?? install(agent);
    if (!scope) return undefined;
    const cancellation = new AbortController();
    const deliverySignal = AbortSignal.any([signal, cancellation.signal]);
    const uploads = new Map();
    const declarations = new Map();
    let marked = false;
    function markDelivery() {
      if (marked) return;
      mark();
      marked = true;
    }
    // A preflight, conflict or refusal is not a deliverable. Prevent a
    // subsequent present/deliver_file from writing the same path implicitly.
    const blocked = new Map();
    function refusal(path) {
      const code = blocked.get(resolve(root, path));
      if (code) throw new ChannelError('FILE_DELIVERY_FAILED', { message: CLOUD_ERRORS.get(code) });
    }
    async function savedFor(requested, path) {
      refusal(requested);
      for (const [local, saved] of declarations) {
        if (saved !== undefined && await workspaceFile(root, local) === path) return deliveredFile(saved);
      }
      return undefined;
    }
    function declare(path, saved) {
      if (scope.active !== turn || deliverySignal.aborted || !populated(path)) return;
      markDelivery();
      if (saved !== undefined || !declarations.has(path)) declarations.set(path, saved);
    }
    const turn = { root, authorize, mark: markDelivery, signal: deliverySignal, uploads, savedFor };
    scope.active = turn;
    return {
      close() { if (scope.active === turn) scope.active = undefined; },
      cancel() { cancellation.abort(); },
      uploadResult(path, value) {
        if (scope.active !== turn || deliverySignal.aborted || !populated(path) || !populated(root)) return;
        const key = resolve(root, path);
        if (value?.ok === true && value.status === 'uploaded') {
          blocked.delete(key);
          declare(path, { display: value.fileName, url: value.url });
        } else if (value?.ok === true && value.status === 'ready') {
          blocked.set(key, 'CONFIRM_REQUIRED');
        } else {
          blocked.set(key, value?.status === 'conflict' ? 'NAME_CONFLICT' : 'UPLOAD_FAILED');
        }
      },
      declare,
      async finish(outcome) {
        if ((uploads.size === 0 && declarations.size === 0) || (outcome.error !== undefined && outcome !== OUTCOME.empty)) return outcome;
        try {
          deliverySignal.throwIfAborted();
          if (!await authorize()) throw new ChannelError('FILE_DELIVERY_DENIED');
          const filesToDeliver = await Promise.all(Array.from(declarations, async ([path, saved]) => {
            const local = await workspaceFile(root, path);
            if (saved === undefined) refusal(path);
            return [local, saved];
          }));
          for (const [path, saved] of filesToDeliver) {
            if (saved !== undefined) uploads.set(path, deliveredFile(saved));
          }
          deliverySignal.throwIfAborted();
          for (const [path] of filesToDeliver) {
            if (!uploads.has(path)) uploads.set(path, deliver(root, path, deliverySignal));
          }
          const files = await Promise.all(uploads.values());
          if (!await authorize()) throw new ChannelError('FILE_DELIVERY_DENIED');
          deliverySignal.throwIfAborted();
          return { text: populated(outcome.text) ? outcome.text : '文件已生成。', files };
        } catch (error) {
          if (deliverySignal.aborted) return OUTCOME.cancelled;
          if (error instanceof ChannelError) return { error: error.message };
          const failure = new ChannelError('FILE_DELIVERY_INTERNAL', { cause: error });
          report(failure);
          return { error: failure.message };
        }
      },
    };
  }

  function detach(agent) {
    const scope = scopes.get(agent);
    if (!scope) return;
    scopes.delete(agent);
    scope.active = undefined;
    scope.dispose();
  }

  return { begin, detach, close: () => { for (const agent of scopes.keys()) detach(agent); } };
}
