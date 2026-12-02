import { readFileSync } from 'node:fs';

const location = new URL('./iam-client-bootstrap.json', import.meta.url);
const invalidBootstrap = () => Object.assign(new Error('packaged IAM client secret is invalid or unreadable'), {
  code: 'IAM_CLIENT_SECRET_CONFIG_INVALID',
});

export function readPackagedIamClientSecret(scope) {
  let text;
  try {
    text = readFileSync(location, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw invalidBootstrap();
  }
  let seed;
  try {
    seed = JSON.parse(text);
  } catch {
    // A JSON parser error can quote the credential.
    throw invalidBootstrap();
  }
  const nonempty = (value) => typeof value === 'string' && value.length > 0;
  if (seed?.schema !== 'heluo-iam-client-bootstrap/1'
    || [seed.issuer, seed.discoveryUrl, seed.tokenEndpoint].some((value) => value !== null && !nonempty(value))
    || (seed.issuer === null) === (seed.discoveryUrl === null)
    || (seed.issuer !== null && seed.tokenEndpoint === null)
    || ![seed.clientId, seed.method, seed.ref, seed.value].every(nonempty)
    || !seed.value.isWellFormed()) {
    throw invalidBootstrap();
  }

  // In Discovery mode the verified issuer comes from the packaged Discovery
  // URL. Explicit token-endpoint overrides must also match the private build.
  const issuerMatches = seed.issuer === null
    ? !scope.configuredIssuer && seed.discoveryUrl === scope.discoveryUrl
    : !scope.discoveryUrl && seed.issuer === scope.issuer;
  if (issuerMatches && seed.tokenEndpoint === (scope.tokenEndpoint || null)
    && seed.clientId === scope.clientId && seed.method === scope.method && seed.ref === scope.ref) {
    return seed.value;
  }
  return undefined;
}
