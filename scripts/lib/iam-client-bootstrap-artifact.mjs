export const PRIVATE_SCHEMA = 'heluo-private-release/1';
export const PRIVATE_METADATA_FILE = 'heluo-private-release.json';
export const IAM_CLIENT_BOOTSTRAP_SCHEMA = 'heluo-iam-client-bootstrap/1';

const BOOTSTRAP_BASENAME = 'iam-client-bootstrap.json';
const KEYCHAIN_SRC = 'node_modules/@heluo/forge-credentials-keychain/src';
export const IAM_CLIENT_BOOTSTRAP_FILE = `${KEYCHAIN_SRC}/${BOOTSTRAP_BASENAME}`;
export const IAM_CLIENT_BOOTSTRAP_RUNTIME = `${KEYCHAIN_SRC}/iam-client-bootstrap.mjs`;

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

function isEndpoint(value) {
  if (!isNonEmptyString(value)) return false;
  const url = URL.parse(value);
  return url !== null && ['http:', 'https:'].includes(url.protocol)
    && !url.username && !url.password && !url.search && !url.hash;
}

function hasBootstrapFormat(value) {
  const fields = ['schema', 'issuer', 'discoveryUrl', 'tokenEndpoint', 'clientId', 'method', 'ref', 'value'];
  if (value === null || typeof value !== 'object' || Object.keys(value).length !== fields.length
    || !fields.every(field => Object.hasOwn(value, field))) return false;
  return value.schema === IAM_CLIENT_BOOTSTRAP_SCHEMA
    && (value.discoveryUrl === null
      ? isEndpoint(value.issuer) && isEndpoint(value.tokenEndpoint)
      : value.issuer === null && isEndpoint(value.discoveryUrl) && (value.tokenEndpoint === null || isEndpoint(value.tokenEndpoint)))
    && isNonEmptyString(value.clientId) && value.clientId.trim() !== ''
    && ['client_secret_basic', 'client_secret_post'].includes(value.method)
    && typeof value.ref === 'string' && /^[a-z][a-z0-9-]*$/u.test(value.ref)
    && isNonEmptyString(value.value) && value.value.isWellFormed();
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
    if (!hasBootstrapFormat(parseJson(entry))) problems.push(`${label}: invalid bootstrap format (value not printed)`);
  }
  if (!files.get(IAM_CLIENT_BOOTSTRAP_RUNTIME)?.content.length) problems.push(`${label}: missing bootstrap runtime`);
  return problems;
}
