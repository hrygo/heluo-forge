import { createHash, randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { ChannelError } from './errors.mjs';
import { populated } from './protocol.mjs';

const BOT_ID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/u;
const ENTERPRISE_PACKAGES = ['@heluo/forge-core-iam', '@heluo/forge-enterprise-bundle'];
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function readBotId(filename) {
  try {
    const id = readFileSync(filename, 'utf8').trim();
    if (!BOT_ID.test(id)) throw new ChannelError('STORE_UNAVAILABLE');
    return id;
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

function provisionBotId(directory) {
  const filename = join(directory, 'bot-id');
  const saved = readBotId(filename);
  if (saved) return saved;
  const value = randomUUID();
  const temporary = join(directory, 'bot-id-' + value + '.tmp');
  writeFileSync(temporary, value + '\n', { flag: 'wx', mode: 0o600, flush: true });
  try {
    // A complete file becomes visible only if no other process already published this Profile's ID.
    linkSync(temporary, filename);
    return value;
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const adopted = readBotId(filename);
    if (!adopted) throw new ChannelError('STORE_UNAVAILABLE');
    return adopted;
  } finally {
    unlinkSync(temporary);
  }
}

export function createInstance(config, getProfile) {
  let instance;
  return function getInstance() {
    if (instance) return instance;
    const profile = getProfile();
    if (typeof profile?.dir !== 'string' || !isAbsolute(profile.dir)
      || typeof profile.home !== 'string' || !isAbsolute(profile.home)) {
      throw new ChannelError('HOST_UNAVAILABLE');
    }
    try {
      const root = config.stateDirectory ?? join(profile.home, 'forge-xiaoyuan');
      const directory = join(root, 'instances', digest(realpathSync(profile.dir)));
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      instance = Object.freeze({ root: directory, botId: provisionBotId(directory) });
      return instance;
    } catch (error) {
      if (error instanceof ChannelError) throw error;
      throw new ChannelError('STORE_UNAVAILABLE', { cause: error });
    }
  };
}

function connectionScope(config) {
  const scope = [config.apiBaseUrl, config.brokerUrl, config.legacyStorageScope ?? ''];
  if (config.connectionEnvironment) scope.push(config.connectionEnvironment);
  return scope;
}

export function storageLocation(config, identity, instance) {
  const key = digest([...connectionScope(config), identity.key, instance.botId]);
  return {
    directory: join(instance.root, key),
    keyReference: 'heluo_xiaoyuan_state_' + key,
    subscription: 'heluo-xiaoyuan-' + key.slice(0, 32),
  };
}

function loggedIn(iam) {
  const value = iam?.getSession?.();
  const principal = value?.principal;
  if (value?.signedIn !== true || !populated(principal?.issuer) || !populated(principal.subject)) {
    throw new ChannelError('SIGN_IN_REQUIRED');
  }
  return principal;
}

function validUserId(value) {
  return populated(value) && value === value.trim() && value.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(value);
}

function enterpriseBindingKey({ issuer, subject }, userId, botId) {
  return digest([issuer, subject, userId, botId]);
}

export async function requireIdentity(config, getIam, getInstance) {
  if (!config.enabled) throw new ChannelError('DISABLED');
  const iam = getIam();
  const { issuer, subject } = loggedIn(iam);
  let workNo;
  try {
    workNo = iam.getIdentityProfile?.()?.workNo;
  } catch { /* The optional cache can be unavailable. */ }
  if (!validUserId(workNo) && typeof iam.resolveIdentityProfile === 'function') {
    try {
      workNo = (await iam.resolveIdentityProfile())?.workNo;
    } catch { /* The session is checked again before using its username. */ }
  }
  const currentIam = getIam();
  const current = loggedIn(currentIam);
  if (iam !== currentIam || issuer !== current.issuer || subject !== current.subject) {
    throw new ChannelError('SIGN_IN_REQUIRED');
  }
  const hasWorkNo = validUserId(workNo);
  const userId = hasWorkNo ? workNo : subject;
  if (!validUserId(userId)) throw new ChannelError('WORK_NO_UNAVAILABLE');
  const { botId } = getInstance();
  return {
    userId, userIdSource: hasWorkNo ? 'workNo' : 'username', botId, botName: config.botName,
    key: enterpriseBindingKey(current, userId, botId),
  };
}

function enterprisePackage(name) {
  return typeof name === 'string' && ENTERPRISE_PACKAGES.some((pkg) => name === pkg || name.startsWith(pkg + '@'));
}

export function createBindingIdentity(config, { getIam, getLoader, getProfile, getInstance }) {
  function allowed() {
    if (!config.enabled || getIam() !== undefined) return false;
    const loader = getLoader();
    const profile = getProfile();
    if (!profile || typeof loader?.entries !== 'function' || profile.startedBundles?.some(enterprisePackage)) return false;
    return ![...loader.entries()].some(({ options }) => options.id === 'heluo-iam' || enterprisePackage(options.name));
  }

  function filename() {
    const { root, botId } = getInstance();
    const scope = digest([...connectionScope(config), botId]);
    return join(root, 'manual-binding-' + scope + '.json');
  }

  function manualOwner(userId) {
    const { botId } = getInstance();
    return { userId, botId, botName: config.botName, key: digest(['manual-binding', userId, botId]) };
  }

  function read() {
    try {
      const userId = JSON.parse(readFileSync(filename(), 'utf8'));
      if (!validUserId(userId)) throw new ChannelError('STORE_UNAVAILABLE');
      return manualOwner(userId);
    } catch (cause) {
      if (cause?.code === 'ENOENT') return undefined;
      if (cause instanceof ChannelError) throw cause;
      throw new ChannelError('STORE_UNAVAILABLE', { cause });
    }
  }

  function candidate(userId) {
    if (!allowed()) throw new ChannelError('FORBIDDEN');
    if (!validUserId(userId)) throw new ChannelError('BAD_REQUEST');
    return manualOwner(userId);
  }

  return {
    allowed, candidate, read,
    async accessToken(owner) {
      const iam = getIam();
      const principal = loggedIn(iam);
      if (enterpriseBindingKey(principal, owner.userId, owner.botId) !== owner.key) {
        throw new ChannelError('SIGN_IN_REQUIRED');
      }
      let token;
      try {
        token = await iam.getAccessToken?.();
      } catch (cause) {
        if (cause?.name !== 'IamError') throw cause;
        if (cause.code === 'IAM_NOT_SIGNED_IN' || cause.code === 'IAM_REAUTH_REQUIRED') {
          throw new ChannelError('SIGN_IN_REQUIRED');
        }
        throw new ChannelError('BINDING_TOKEN_UNAVAILABLE');
      }
      const latestIam = getIam();
      if (latestIam !== iam || enterpriseBindingKey(loggedIn(latestIam), owner.userId, owner.botId) !== owner.key) {
        throw new ChannelError('SIGN_IN_REQUIRED');
      }
      return token;
    },
    async current() {
      if (!allowed()) return requireIdentity(config, getIam, getInstance);
      const owner = read();
      if (!owner) throw new ChannelError('MANUAL_USER_REQUIRED');
      return owner;
    },
    rememberIssued(userId) {
      candidate(userId);
      const path = filename();
      const temporary = path + '.' + randomUUID() + '.tmp';
      try {
        writeFileSync(temporary, JSON.stringify(userId) + '\n', { flag: 'wx', mode: 0o600, flush: true });
        try { renameSync(temporary, path); } finally { rmSync(temporary, { force: true }); }
      } catch (cause) {
        throw new ChannelError('STORE_UNAVAILABLE', { cause });
      }
    },
  };
}
