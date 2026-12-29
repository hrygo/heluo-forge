import { MAX_USER_CONTEXT_WINDOW, validateManagedModels } from './model-options.mjs';
import { parseHttpUrl, parseHttpsOrLoopbackUrl, parseRedirectUri } from './http-url.mjs';
import { RESERVED_REQUEST_HEADERS } from './header-contract.mjs';

// RFC 7230 token: the only shape accepted for a header name, a header value and
// a claim name. A field-value may legally carry obs-text and separators, so this
// is a deliberate narrowing: no deployed gateway value needs those characters,
// and staying at token level is what stops a newline or a second header from
// being smuggled in through configuration.
const HTTP_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;

// Mirrors userinfo.PROFILE_FIELD_KEYS. config.mjs also ships in the private
// bundle maker's toolchain, which deliberately carries only the validator closure, so it
// must not import the UserInfo client; a unit test keeps the two lists equal.
// 内部键（issue #877）与 IAM 实测声明：workNo=工号(employeeNumber)、
// name=姓名(displayName)、oaAccount=OA 账号(giveName)、email=邮箱(email)、
// department=部门名称(orgName)、departmentPath=部门路径(orgPath)。
// IAM 无岗位声明，position 不在白名单内。
export const PROFILE_FIELD_KEYS = Object.freeze([
  'workNo', 'name', 'email', 'oaAccount', 'department', 'departmentPath',
]);

// Single source of truth for the default official host services that prove an
// official login path is still mounted. exclusive.mjs imports and re-exports
// this constant so config.mjs keeps its fixed validator closure.
export const DEFAULT_EXCLUSIVE_SERVICES = Object.freeze(['deepseekAccount']);

// Cordis 用 standard-schema 校验插件配置：Config['~standard'].validate(config)
// 必须同步返回 { value } 或 { issues }。这里不依赖外部校验库，保持包骨架可在
// 没有 DSH 运行时的环境下测试。

// Authentication configuration is a tagged union. This schema alone never
// supplies a secret or enables the staged confidential service implementation.
const FORBIDDEN_AUTH_FIELDS = [
  'clientSecret', 'client_secret', 'Authorization', 'authorization', 'headers', 'body',
  'authorizationHeader', 'tokenHeaders', 'tokenBody', 'clientAuthBody', 'clientAuthentication',
  'pkce', 'pkceMethod', 'codeChallengeMethod', 'code_challenge_method', 'disablePkce',
];

export const NETWORK_ZONE_IDS = Object.freeze(['dev', 'office']);
export const hasGatewayZones = (config) => NETWORK_ZONE_IDS.some(zone => Object.hasOwn(config, zone));

export const CONFIG_FIELDS = [
  ...NETWORK_ZONE_IDS,
  'configFrom',
  'authMode',
  'clientAuthMethod',
  'clientSecretRef',
  'allowInsecureClientAuthHttp',
  'discoveryUrl',
  'issuer',
  'authorizationEndpoint',
  'tokenEndpoint',
  'jwksUri',
  'revocationEndpoint',
  'revocationMode',
  'endSessionEndpoint',
  'userInfoEndpoint',
  'clientId',
  'scopes',
  'redirectPath',
  'callbackPort',
  'callbackAddress',
  'postLogoutRedirectUri',
  'redirectUri',
  'gatewayResource',
  'gatewayConsoleUrl',
  'gatewayCredentialGuideUrl',
  'gatewayClaimUrl',
  'gatewayClaimTokenRef',
  'gatewayClaimTimeoutMs',
  'iamTokenHeader',
  'consumerTypeHeader',
  'consumerType',
  'exclusiveServices',
  'profileFields',
  'defaultProvider',
  'defaultModel',
  'managedModels',
  'tokenExchangeTargets',
  'refreshSkewSeconds',
  'attemptTimeoutSeconds',
  'httpTimeoutMs',
  'modelStreamIdleTimeoutMs',
  'modelStreamMaxRetries',
  'maxContextWindow',
  'logoutMode',
  'requireExclusive',
];

const STRING_FIELDS = [
  'discoveryUrl',
  'issuer',
  'authorizationEndpoint',
  'tokenEndpoint',
  'jwksUri',
  'revocationEndpoint',
  'endSessionEndpoint',
  'userInfoEndpoint',
  'clientId',
  'postLogoutRedirectUri',
  'redirectUri',
  'gatewayResource',
  'gatewayConsoleUrl',
  'gatewayCredentialGuideUrl',
  'gatewayClaimUrl',
  'gatewayClaimTokenRef',
  'defaultProvider',
  'defaultModel',
];

// The deployed gateway's identity header names. Exported so the transport and
// the managed-model boundary share one source instead of repeating literals.
export const DEFAULT_IAM_TOKEN_HEADER = 'X-IAM-Token';
export const DEFAULT_MODEL_STREAM_IDLE_MS = 630_000;
export const DEFAULT_MODEL_STREAM_RETRIES = 5;

export const DEFAULT_CONSUMER_TYPE_HEADER = 'X-Consumer-Type';
export const DEFAULT_CONSUMER_TYPE = 'personal';

const DEFAULTS = {
  // Where the enterprise configuration comes from. The employee build writes
  // `unified-file` into the plugin's row; a profile-level row repeats the
  // field when it overrides another one.
  configFrom: 'patch',
  authMode: 'public',
  clientAuthMethod: 'none',
  discoveryUrl: '',
  issuer: '',
  authorizationEndpoint: '',
  tokenEndpoint: '',
  jwksUri: '',
  revocationEndpoint: '',
  revocationMode: 'access_token_query',
  endSessionEndpoint: '',
  userInfoEndpoint: '',
  clientId: '',
  scopes: ['openid', 'profile', 'offline_access'],
  redirectPath: '/iam/callback',
  postLogoutRedirectUri: '',
  redirectUri: '',
  gatewayResource: '',
  gatewayConsoleUrl: '',
  gatewayCredentialGuideUrl: '',
  gatewayClaimUrl: '',
  gatewayClaimTokenRef: '',
  gatewayClaimTimeoutMs: 120_000,
  // Gateway identity headers stay configurable so the AIGS switch is a config
  // change; the defaults are the values the deployed gateway accepts today.
  iamTokenHeader: DEFAULT_IAM_TOKEN_HEADER,
  consumerTypeHeader: DEFAULT_CONSUMER_TYPE_HEADER,
  consumerType: DEFAULT_CONSUMER_TYPE,
  // Host services whose presence proves an official login path is still mounted.
  exclusiveServices: [...DEFAULT_EXCLUSIVE_SERVICES],
  // UserInfo claim mapping. Empty keeps the profile absent instead of guessing.
  profileFields: null,
  defaultProvider: 'enterprise',
  defaultModel: '',
  managedModels: null,
  tokenExchangeTargets: null,
  // On-demand refresh lead and fallback for short background renewal windows.
  refreshSkewSeconds: 60,
  attemptTimeoutSeconds: 300,
  httpTimeoutMs: 10000,
  modelStreamIdleTimeoutMs: DEFAULT_MODEL_STREAM_IDLE_MS,
  modelStreamMaxRetries: DEFAULT_MODEL_STREAM_RETRIES,
  maxContextWindow: MAX_USER_CONTEXT_WINDOW,
  logoutMode: 'local',
  requireExclusive: true,
};

function issue(path, message) {
  return { message, path: [path] };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validGatewayLink(input) {
  const url = parseHttpUrl(input);
  return typeof input === 'string' && url !== null && !url.username && !url.password;
}

function validGatewayClaimUrl(input) {
  const url = parseHttpUrl(input);
  return typeof input === 'string' && url !== null && !url.username && !url.password && !url.search && !url.hash;
}

// Only gateway/claim endpoints vary by installation. Never let a network block override
// identity, provider or credential settings. Check both networks before selection.
export function validateGatewayZones(source) {
  const issues = [];
  const value = {};
  const conflict = 'global and per-network gateway settings cannot be combined';
  if (Object.hasOwn(source, 'managedModels')) issues.push({ path: ['managedModels', 'baseURL'], message: conflict });
  if (Object.hasOwn(source, 'gatewayConsoleUrl')) issues.push(issue('gatewayConsoleUrl', conflict));
  const hasZonedClaimUrl = NETWORK_ZONE_IDS.some(zone => isPlainObject(source[zone]) && Object.hasOwn(source[zone], 'gatewayClaimUrl') && source[zone].gatewayClaimUrl !== undefined && source[zone].gatewayClaimUrl !== '');
  if (hasZonedClaimUrl && Object.hasOwn(source, 'gatewayClaimUrl') && source.gatewayClaimUrl !== undefined && source.gatewayClaimUrl !== '') {
    issues.push(issue('gatewayClaimUrl', conflict));
  }
  for (const zone of NETWORK_ZONE_IDS) {
    const group = source[zone] === undefined ? {} : source[zone];
    if (!isPlainObject(group) || Object.keys(group).some(key => key !== 'managedModels' && key !== 'gatewayConsoleUrl' && key !== 'gatewayClaimUrl')) {
      issues.push(issue(zone, 'a network must contain only managedModels, gatewayConsoleUrl and optional gatewayClaimUrl'));
      continue;
    }
    const models = validateManagedModels(group.managedModels);
    if (!models.value) {
      issues.push({ path: [zone, 'managedModels', 'baseURL'], message: 'a valid gateway baseURL is required' });
    }
    if (!validGatewayLink(group.gatewayConsoleUrl)) {
      issues.push({ path: [zone, 'gatewayConsoleUrl'], message: 'a gateway console HTTP or HTTPS URL without userinfo is required' });
    }
    const zoneConfig = { managedModels: models.value, gatewayConsoleUrl: group.gatewayConsoleUrl };
    if (group.gatewayClaimUrl !== undefined && group.gatewayClaimUrl !== null && group.gatewayClaimUrl !== '') {
      if (!validGatewayClaimUrl(group.gatewayClaimUrl)) {
        issues.push({ path: [zone, 'gatewayClaimUrl'], message: 'a gateway claim HTTP or HTTPS URL without userinfo, query or fragment is required' });
      } else {
        zoneConfig.gatewayClaimUrl = group.gatewayClaimUrl.replace(/\/+$/u, '');
      }
    }
    value[zone] = zoneConfig;
  }
  return issues.length ? { issues } : { value };
}

/**
 * Validate and normalize plugin config. Unknown keys are ignored so a future
 * DSH profile can carry forward-compatible settings without failing startup.
 *
 * @param {unknown} input
 * @returns {{ value: Record<string, unknown> } | { issues: Array<{ message: string, path: string[] }> }}
 */
export function validateConfig(input) {
  if (input === null) {
    return { issues: [issue('', 'config must be an object')] };
  }
  const source = input ?? {};
  if (!isPlainObject(source)) {
    return { issues: [issue('', 'config must be an object')] };
  }

  const issues = [];
  const value = { ...DEFAULTS, scopes: [...DEFAULTS.scopes], exclusiveServices: [...DEFAULTS.exclusiveServices] };

  for (const key of FORBIDDEN_AUTH_FIELDS) {
    if (Object.hasOwn(source, key)) issues.push(issue(key, 'authentication overrides and PKCE switches are not supported'));
  }
  if (source.configFrom !== undefined && source.configFrom !== null) {
    if (!['patch', 'unified-file'].includes(source.configFrom)) {
      issues.push(issue('configFrom', 'configFrom must be patch or unified-file'));
    } else {
      value.configFrom = source.configFrom;
    }
  }
  const mode = source.authMode === undefined ? 'public' : source.authMode;
  const method = source.clientAuthMethod === undefined ? 'none' : source.clientAuthMethod;
  if (!['public', 'confidential'].includes(mode)) {
    issues.push(issue('authMode', 'authMode must be public or confidential'));
  } else if (mode === 'public') {
    if (method !== 'none') issues.push(issue('clientAuthMethod', 'public authentication only permits none'));
    if (Object.hasOwn(source, 'clientSecretRef')) issues.push(issue('clientSecretRef', 'public authentication must not contain a secret reference'));
  } else {
    const validMethod = ['client_secret_basic', 'client_secret_post'].includes(method);
    const validRef = typeof source.clientSecretRef === 'string' && /^[a-z][a-z0-9-]*$/u.test(source.clientSecretRef);
    if (!validMethod || !validRef) {
      issues.push(issue('authMode', 'confidential authentication requires an explicit method and reference'));
      if (!validMethod) issues.push(issue('clientAuthMethod', 'confidential authentication requires an explicit supported method'));
      if (!validRef) issues.push(issue('clientSecretRef', 'confidential authentication requires a record selector matching ^[a-z][a-z0-9-]*$'));
    } else {
      value.clientAuthMethod = method;
      value.clientSecretRef = source.clientSecretRef;
    }
  }
  if (mode === 'confidential') value.authMode = mode;
  if (Object.hasOwn(source, 'allowInsecureClientAuthHttp')) {
    const allowInsecureClientAuthHttp = source.allowInsecureClientAuthHttp;
    if (mode !== 'confidential' || typeof allowInsecureClientAuthHttp !== 'boolean') {
      issues.push(issue('allowInsecureClientAuthHttp', 'allowInsecureClientAuthHttp must be a boolean and is only valid for confidential authentication'));
    } else {
      value.allowInsecureClientAuthHttp = allowInsecureClientAuthHttp;
    }
  }

  for (const key of STRING_FIELDS) {
    const raw = source[key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') {
      issues.push(issue(key, `${key} must be a string`));
      continue;
    }
    value[key] = raw;
  }

  const scopes = source.scopes;
  if (scopes !== undefined && scopes !== null) {
    if (!Array.isArray(scopes) || scopes.some((item) => typeof item !== 'string' || item.length === 0)) {
      issues.push(issue('scopes', 'scopes must be an array of non-empty strings'));
    } else if (!scopes.includes('openid')) {
      // The flow verifies an ID token; without `openid` the IdP returns none and
      // every login would fail later with a confusing token error.
      issues.push(issue('scopes', 'scopes must include openid'));
    } else {
      value.scopes = [...scopes];
    }
  }

  for (const key of ['iamTokenHeader', 'consumerTypeHeader', 'consumerType']) {
    const raw = source[key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string' || !HTTP_TOKEN.test(raw)) {
      // A name or value that is not an RFC 7230 token could smuggle a second
      // header or a line break into the request.
      issues.push(issue(key, `${key} must be an HTTP token`));
      continue;
    }
    value[key] = raw;
  }

  // The transport writes the identity fields after the enterprise header set;
  // reserve the release and audit header names so identity fields cannot
  // overwrite their values.
  const reserved = new Map(RESERVED_REQUEST_HEADERS.map(name => [name.toLowerCase(), name]));
  for (const key of ['iamTokenHeader', 'consumerTypeHeader']) {
    const configured = value[key];
    if (typeof configured !== 'string') continue;
    const shadowed = reserved.get(configured.toLowerCase());
    if (shadowed) issues.push(issue(key, `${key} must not reuse the reserved enterprise header ${shadowed}`));
  }
  if (typeof value.iamTokenHeader === 'string' && typeof value.consumerTypeHeader === 'string'
    && value.iamTokenHeader.toLowerCase() === value.consumerTypeHeader.toLowerCase()) {
    issues.push(issue('consumerTypeHeader', 'consumerTypeHeader must differ from iamTokenHeader'));
  }

  const exclusiveServices = source.exclusiveServices;
  if (exclusiveServices !== undefined && exclusiveServices !== null) {
    if (!Array.isArray(exclusiveServices) || exclusiveServices.length === 0
      || exclusiveServices.some((item) => typeof item !== 'string' || !HTTP_TOKEN.test(item))) {
      issues.push(issue('exclusiveServices', 'exclusiveServices must be a non-empty array of HTTP tokens'));
    } else {
      value.exclusiveServices = [...exclusiveServices];
    }
  }

  const profileFields = source.profileFields;
  if (profileFields !== undefined && profileFields !== null) {
    if (!isPlainObject(profileFields)) {
      issues.push(issue('profileFields', `profileFields must map ${PROFILE_FIELD_KEYS.join('/')} to claim names`));
    } else {
      const unknown = Object.keys(profileFields).filter((key) => !PROFILE_FIELD_KEYS.includes(key));
      const invalid = Object.values(profileFields).some((item) => typeof item !== 'string' || !HTTP_TOKEN.test(item));
      if (unknown.length > 0) {
        issues.push(issue('profileFields', `profileFields only accepts ${PROFILE_FIELD_KEYS.join('/')}`));
      } else if (invalid) {
        issues.push(issue('profileFields', 'profileFields values must be claim-name tokens'));
      } else {
        value.profileFields = Object.freeze({ ...profileFields });
      }
    }
  }

  const redirectPath = source.redirectPath;
  if (redirectPath !== undefined && redirectPath !== null) {
    if (typeof redirectPath !== 'string' || !redirectPath.startsWith('/')) {
      issues.push(issue('redirectPath', 'redirectPath must start with /'));
    } else {
      let parsedPath;
      try {
        parsedPath = new URL(redirectPath, 'https://callback.invalid');
      } catch {
        parsedPath = null;
      }
      if (!parsedPath || parsedPath.pathname !== redirectPath || parsedPath.search || parsedPath.hash) {
        issues.push(issue('redirectPath', 'redirectPath must be an absolute path without query or fragment'));
      } else if (redirectPath !== '/' && redirectPath.endsWith('/')) {
        // dsh-host-webserver routes are absolute pathnames without a trailing
        // slash; registering `/x/` would not match the URL the IdP returns.
        issues.push(issue('redirectPath', 'redirectPath must not end with /'));
      } else if (redirectPath === '/') {
        issues.push(issue('redirectPath', 'redirectPath must not be the site root'));
      } else if (redirectPath === '/api/forge-iam' || redirectPath.startsWith('/api/forge-iam/')) {
        // That prefix is the authenticated management API; a callback there
        // would be rejected by connection authentication in the browser.
        issues.push(issue('redirectPath', 'redirectPath must not overlap /api/forge-iam'));
      } else {
        value.redirectPath = redirectPath;
      }
    }
  }

  // Absent means the host web server keeps the callback. 0 asks the plugin to
  // bind a loopback listener on an OS-assigned port, which is what IAM accepts
  // and what the native-app best practice recommends; 1024-65535 pins the port
  // for an authorization server that still needs a pre-registered value.
  if (source.callbackPort !== undefined && source.callbackPort !== null) {
    if (!Number.isInteger(source.callbackPort)
      || (source.callbackPort !== 0 && (source.callbackPort < 1024 || source.callbackPort > 65535))) {
      issues.push(issue('callbackPort', 'callbackPort must be 0 (OS-assigned) or an integer between 1024 and 65535'));
    } else {
      value.callbackPort = source.callbackPort;
    }
  }

  if (source.callbackAddress !== undefined && source.callbackAddress !== null) {
    if (!['auto', '127.0.0.1', '::1'].includes(source.callbackAddress)) {
      issues.push(issue('callbackAddress', "callbackAddress must be 'auto', '127.0.0.1' or '::1'"));
    } else {
      value.callbackAddress = source.callbackAddress;
    }
  }

  // A pinned port makes the redirect URI a derived value, not a preference.
  // An OS-assigned port cannot appear in config at all: it is only known after
  // binding, so an explicit redirectUri would be stale.
  const pinnedPort = typeof value.callbackPort === 'number' && value.callbackPort > 0;
  const fixedRedirect = pinnedPort
    ? `http://${value.callbackAddress === '::1' ? '[::1]' : '127.0.0.1'}:${value.callbackPort}${value.redirectPath}`
    : '';

  if (value.redirectUri) {
    const { error } = parseRedirectUri(value.redirectUri, value.redirectPath);
    if (error) {
      issues.push(issue('redirectUri', error));
    } else if (value.callbackPort === 0) {
      issues.push(issue('redirectUri', 'redirectUri cannot be set when callbackPort is 0: the port is assigned at run time'));
    } else if (fixedRedirect && value.redirectUri !== fixedRedirect) {
      issues.push(issue('redirectUri', `redirectUri must equal ${fixedRedirect} when callbackPort is set`));
    }
  }

  if (value.postLogoutRedirectUri) {
    if (!parseHttpUrl(value.postLogoutRedirectUri)) {
      issues.push(issue('postLogoutRedirectUri', 'postLogoutRedirectUri must be an absolute HTTP or HTTPS URL'));
    }
  }

  for (const field of ['gatewayConsoleUrl', 'gatewayCredentialGuideUrl']) {
    if (!value[field]) continue;
    if (!validGatewayLink(value[field])) {
      issues.push(issue(field, `${field} must be an absolute HTTP or HTTPS URL without userinfo`));
    }
  }

  if (value.gatewayClaimUrl) {
    if (!validGatewayClaimUrl(value.gatewayClaimUrl)) {
      issues.push(issue('gatewayClaimUrl', 'gatewayClaimUrl must be an absolute HTTP or HTTPS URL without userinfo, query or fragment'));
    } else {
      value.gatewayClaimUrl = value.gatewayClaimUrl.replace(/\/+$/u, '');
    }
  }

  if (value.gatewayClaimTokenRef) {
    if (!/^[a-z][a-z0-9_-]*$/u.test(value.gatewayClaimTokenRef)) {
      issues.push(issue('gatewayClaimTokenRef', 'gatewayClaimTokenRef must match ^[a-z][a-z0-9_-]*$'));
    }
  }

  if (source.gatewayClaimTimeoutMs !== undefined && source.gatewayClaimTimeoutMs !== null) {
    if (!Number.isInteger(source.gatewayClaimTimeoutMs) || source.gatewayClaimTimeoutMs < 1_000 || source.gatewayClaimTimeoutMs > 300_000) {
      issues.push(issue('gatewayClaimTimeoutMs', 'gatewayClaimTimeoutMs must be an integer between 1000 and 300000'));
    } else {
      value.gatewayClaimTimeoutMs = source.gatewayClaimTimeoutMs;
    }
  }

  for (const key of ['refreshSkewSeconds', 'attemptTimeoutSeconds', 'httpTimeoutMs']) {
    const raw = source[key];
    if (raw === undefined || raw === null) continue;
    const minimum = key === 'refreshSkewSeconds' ? 0 : 1;
    if (!Number.isInteger(raw) || raw < minimum) {
      issues.push(issue(key, `${key} must be an integer >= ${minimum}`));
      continue;
    }
    value[key] = raw;
  }

  for (const [key, min, max] of [
    ['modelStreamIdleTimeoutMs', 1_000, 900_000],
    ['modelStreamMaxRetries', 0, 5],
  ]) {
    const raw = source[key];
    if (raw === undefined || raw === null) continue;
    if (!Number.isInteger(raw) || raw < min || raw > max) {
      issues.push(issue(key, `${key} must be an integer between ${min} and ${max}`));
    } else value[key] = raw;
  }

  if (source.maxContextWindow !== undefined && source.maxContextWindow !== null) {
    if (!Number.isSafeInteger(source.maxContextWindow) || source.maxContextWindow <= 0) {
      issues.push(issue('maxContextWindow', 'maxContextWindow must be a positive safe integer'));
    } else {
      value.maxContextWindow = source.maxContextWindow;
    }
  }

  if (source.revocationMode !== undefined && source.revocationMode !== null) {
    if (!['access_token_query', 'rfc7009'].includes(source.revocationMode)) {
      issues.push(issue('revocationMode', 'revocationMode must be access_token_query or rfc7009'));
    } else {
      value.revocationMode = source.revocationMode;
    }
  }

  if (source.logoutMode !== undefined && source.logoutMode !== null) {
    if (source.logoutMode !== 'local' && source.logoutMode !== 'rp') {
      issues.push(issue('logoutMode', 'logoutMode must be local or rp'));
    } else {
      value.logoutMode = source.logoutMode;
    }
  }

  if (source.requireExclusive !== undefined && source.requireExclusive !== null) {
    if (typeof source.requireExclusive !== 'boolean') {
      issues.push(issue('requireExclusive', 'requireExclusive must be a boolean'));
    } else {
      value.requireExclusive = source.requireExclusive;
    }
  }

  if (value.logoutMode === 'rp' && !value.endSessionEndpoint && !value.discoveryUrl) {
    issues.push(issue('endSessionEndpoint', 'RP-initiated logout requires endSessionEndpoint or discoveryUrl'));
  }

  const managed = validateManagedModels(source.managedModels);
  if (managed.issues) issues.push(...managed.issues);
  else value.managedModels = managed.value;
  const zoned = hasGatewayZones(source);
  if (zoned) {
    const groups = validateGatewayZones(source);
    if (groups.issues) issues.push(...groups.issues);
    else Object.assign(value, groups.value);
  }
  if ((value.managedModels || zoned) && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(value.defaultProvider)) {
    issues.push(issue('defaultProvider', 'managed model provider must be an exact route ID'));
  }

  if (source.tokenExchangeTargets !== undefined && source.tokenExchangeTargets !== null) {
    if (!isPlainObject(source.tokenExchangeTargets)) {
      issues.push(issue('tokenExchangeTargets', 'tokenExchangeTargets must be an object mapping target IDs to configs'));
    } else {
      const normalizedTargets = {};
      for (const [targetId, rawTarget] of Object.entries(source.tokenExchangeTargets)) {
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(targetId)) {
          issues.push(issue(`tokenExchangeTargets.${targetId}`, 'target ID must be alphanumeric with . _ -'));
          continue;
        }
        if (!isPlainObject(rawTarget)) {
          issues.push(issue(`tokenExchangeTargets.${targetId}`, 'target config must be an object'));
          continue;
        }
        const validEndpoint = typeof rawTarget.endpoint === 'string' && Boolean(parseHttpsOrLoopbackUrl(rawTarget.endpoint));
        const trimmedAudience = typeof rawTarget.audience === 'string' ? rawTarget.audience.trim() : '';
        const validAudience = trimmedAudience.length > 0 && trimmedAudience.length <= 255;
        const validResource = typeof rawTarget.resource === 'string' && Boolean(parseHttpsOrLoopbackUrl(rawTarget.resource));
        if (!validEndpoint) {
          issues.push(issue(`tokenExchangeTargets.${targetId}.endpoint`, 'endpoint must be an HTTPS URL (HTTP is permitted only for loopback hosts)'));
        }
        if (!validAudience) {
          issues.push(issue(`tokenExchangeTargets.${targetId}.audience`, 'audience must be a non-empty string of at most 255 characters'));
        }
        if (!validResource) {
          issues.push(issue(`tokenExchangeTargets.${targetId}.resource`, 'resource must be an HTTPS URL (HTTP is permitted only for loopback hosts)'));
        }
        let maxTtlSeconds = 300;
        if (rawTarget.maxTtlSeconds !== undefined && rawTarget.maxTtlSeconds !== null) {
          if (!Number.isInteger(rawTarget.maxTtlSeconds) || rawTarget.maxTtlSeconds < 1 || rawTarget.maxTtlSeconds > 300) {
            issues.push(issue(`tokenExchangeTargets.${targetId}.maxTtlSeconds`, 'maxTtlSeconds must be an integer between 1 and 300'));
          } else {
            maxTtlSeconds = rawTarget.maxTtlSeconds;
          }
        }
        if (validEndpoint && validAudience && validResource) {
          normalizedTargets[targetId] = Object.freeze({
            endpoint: rawTarget.endpoint.trim(),
            audience: rawTarget.audience.trim(),
            resource: rawTarget.resource.trim().replace(/\/+$/u, ''),
            maxTtlSeconds,
          });
        }
      }
      value.tokenExchangeTargets = Object.freeze(normalizedTargets);
    }
  }

  if (issues.length) return { issues };
  return { value };
}

/**
 * A config is usable only when the client id and either a discovery URL or all
 * three explicit OIDC endpoints are present. Missing values keep the plugin in
 * `unconfigured` rather than falling back. `gatewayResource` is optional: V1
 * authenticates model traffic with a UAG personal credential, so login must not
 * depend on a gateway audience.
 *
 * @param {Record<string, unknown>} config
 * @returns {{ ok: boolean, missing: string[] }}
 */
export function isConfigured(config) {
  const value = config ?? {};
  const missing = [];
  if (!value.clientId) missing.push('clientId');
  if (!value.discoveryUrl) {
    if (!value.issuer) missing.push('issuer');
    if (!value.authorizationEndpoint) missing.push('authorizationEndpoint');
    if (!value.tokenEndpoint) missing.push('tokenEndpoint');
    if (!value.jwksUri) missing.push('jwksUri');
  }
  return { ok: missing.length === 0, missing };
}

export const Config = {
  '~standard': {
    version: 1,
    vendor: 'heluo',
    validate: validateConfig,
  },
};
