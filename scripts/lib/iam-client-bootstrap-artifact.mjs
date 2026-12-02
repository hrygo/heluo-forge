import { declaredPatchPaths, patchPluginRows } from './patch-layer-blocks.mjs';

export const PRIVATE_SCHEMA = 'heluo-private-release/1';
export const PRIVATE_METADATA_FILE = 'heluo-private-release.json';
export const IAM_CLIENT_BOOTSTRAP_SCHEMA = 'heluo-iam-client-bootstrap/2';

const BOOTSTRAP_BASENAME = 'iam-client-bootstrap.json';
const KEYCHAIN_SRC = 'node_modules/@heluo/forge-credentials-keychain/src';
export const IAM_CLIENT_BOOTSTRAP_FILE = `${KEYCHAIN_SRC}/${BOOTSTRAP_BASENAME}`;
export const IAM_CLIENT_BOOTSTRAP_RUNTIME = `${KEYCHAIN_SRC}/iam-client-bootstrap.mjs`;
export const IAM_CLIENT_BOOTSTRAP_INSTALLER = 'heluo-install.mjs';

export function isIamClientBootstrapPath(path) {
  return path.split('/').at(-1).toLowerCase() === BOOTSTRAP_BASENAME;
}

function parseJson(entry) {
  if (entry === undefined) return undefined;
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(entry.content));
  } catch {
    return undefined;
  }
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0');
}

function endpointOf(value) {
  if (!isNonEmptyString(value)) return null;
  const url = URL.parse(value);
  if (url === null || !['http:', 'https:'].includes(url.protocol)
    || url.username || url.password || /[?#]/u.test(url.href)) return null;
  return url;
}

function hasBootstrapFormat(value) {
  if (value === null || typeof value !== 'object') return false;
  const fields = ['schema', 'issuer', 'discoveryUrl', 'tokenEndpoint', 'clientId', 'method', 'ref', 'value'];
  if (Object.hasOwn(value, 'revocationEndpoint')) fields.push('revocationEndpoint');
  if (Object.keys(value).length !== fields.length || !fields.every(field => Object.hasOwn(value, field))) return false;
  return value.schema === IAM_CLIENT_BOOTSTRAP_SCHEMA
    && endpointOf(value.issuer) !== null
    && endpointOf(value.tokenEndpoint)?.href === value.tokenEndpoint
    && (value.revocationEndpoint === undefined || endpointOf(value.revocationEndpoint)?.href === value.revocationEndpoint)
    && (value.discoveryUrl === null || endpointOf(value.discoveryUrl) !== null)
    && isNonEmptyString(value.clientId) && value.clientId.trim() !== ''
    && ['client_secret_basic', 'client_secret_post'].includes(value.method)
    && typeof value.ref === 'string' && /^[a-z][a-z0-9-]*$/u.test(value.ref)
    && isNonEmptyString(value.value) && value.value.isWellFormed();
}

/** Read direct properties in the maker's block-mapping format. */
function patchMapping(lines, indent) {
  const fields = new Map();
  let field;
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const content = line.trimStart();
    if (content === '' || content.startsWith('#')) continue;
    const level = line.length - content.length;
    if (level < indent || !line.startsWith(' '.repeat(level))) return undefined;
    if (level > indent) {
      if (field === undefined) return undefined;
      field.children.push(line);
      continue;
    }
    const match = /^([A-Za-z0-9_.-]+):(?: +(.*))?$/u.exec(content);
    if (match === null || fields.has(match[1])) return undefined;
    field = { inline: match[2] ?? '', children: [] };
    fields.set(match[1], field);
  }
  return fields;
}

function patchString(fields, name) {
  const field = fields.get(name);
  if (field?.children.length !== 0 || !field.inline.startsWith('"')) return undefined;
  try {
    const value = JSON.parse(field.inline);
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

function patchMatchesBootstrap(files, root, bootstrap) {
  const paths = declaredPatchPaths(root);
  if (!paths?.every(path => files.has(path))) return false;
  const iamName = '@heluo/forge-iam';
  const rows = paths.flatMap(path => patchPluginRows(files.get(path).content.toString('utf8')))
    .filter(row => row.id === 'heluo-iam' || row.name === iamName);
  const [row] = rows;
  if (rows.length !== 1 || !row.insertion || row.id !== 'heluo-iam' || row.name !== iamName) return false;
  const properties = patchMapping(row.lines.slice(1), row.indent + 2);
  const disabled = properties?.get('disabled');
  const config = properties?.get('config');
  if (config?.inline !== '' || (disabled !== undefined && (disabled.inline !== 'false' || disabled.children.length !== 0))) return false;
  const fields = patchMapping(config.children, row.indent + 4);
  const binding = fields?.get('clientSecretBootstrap');
  if (binding?.inline !== '') return false;
  const pinned = patchMapping(binding.children, row.indent + 6);
  const pinCount = bootstrap.revocationEndpoint === undefined ? 2 : 3;
  if (pinned?.size !== pinCount || patchString(pinned, 'issuer') !== bootstrap.issuer
    || patchString(pinned, 'tokenEndpoint') !== bootstrap.tokenEndpoint
    || patchString(pinned, 'revocationEndpoint') !== bootstrap.revocationEndpoint) return false;
  const expected = {
    authMode: 'confidential', clientId: bootstrap.clientId,
    clientAuthMethod: bootstrap.method, clientSecretRef: bootstrap.ref,
  };
  if (!Object.entries(expected).every(([name, value]) => patchString(fields, name) === value)) return false;
  if (fields.has('revocationEndpoint') !== (bootstrap.revocationEndpoint !== undefined)
    || endpointOf(patchString(fields, 'revocationEndpoint'))?.href !== bootstrap.revocationEndpoint) return false;
  const tokenEndpoint = endpointOf(patchString(fields, 'tokenEndpoint'))?.href;
  if (bootstrap.discoveryUrl === null) {
    return !fields.has('discoveryUrl') && patchString(fields, 'issuer') === bootstrap.issuer
      && tokenEndpoint === bootstrap.tokenEndpoint;
  }
  return !fields.has('issuer') && patchString(fields, 'discoveryUrl') === bootstrap.discoveryUrl
    && (!fields.has('tokenEndpoint') || tokenEndpoint === bootstrap.tokenEndpoint);
}

/** Check the embedded-secret shape without consulting the maker or exposing payload values. */
export function inspectIamClientBootstrap(files, root) {
  const metadata = parseJson(files.get(PRIVATE_METADATA_FILE));
  const marker = metadata?.config?.clientSecretBootstrap;
  const paths = [...files.keys()].filter(isIamClientBootstrapPath);
  if (paths.length === 0 && marker === undefined) return [];

  const problems = [];
  const label = `package/${IAM_CLIENT_BOOTSTRAP_FILE}`;
  if (root?.name !== '@heluo/forge-enterprise') problems.push(`${label}: requires an enterprise bundle root`);
  if (metadata?.schema !== PRIVATE_SCHEMA || marker !== true) problems.push(`${label}: requires private release metadata with clientSecretBootstrap=true`);
  if (paths.some(path => path !== IAM_CLIENT_BOOTSTRAP_FILE)) problems.push(`${label}: bootstrap file found outside its reserved path`);
  const entry = files.get(IAM_CLIENT_BOOTSTRAP_FILE);
  if (entry === undefined) {
    problems.push(`${label}: missing bootstrap file`);
  } else {
    if (entry.mode !== '0600') problems.push(`${label}: mode must be 0600`);
    const bootstrap = parseJson(entry);
    if (!hasBootstrapFormat(bootstrap)) {
      problems.push(`${label}: invalid bootstrap format (value not printed)`);
    } else if (!patchMatchesBootstrap(files, root, bootstrap)) {
      problems.push(`${label}: missing or mismatched IAM patch binding (values not printed)`);
    }
  }
  if (!files.get(IAM_CLIENT_BOOTSTRAP_RUNTIME)?.content.length) problems.push(`${label}: missing bootstrap runtime`);
  if (!files.get(IAM_CLIENT_BOOTSTRAP_INSTALLER)?.content.length) problems.push(`${label}: missing protected installer`);
  return problems;
}
