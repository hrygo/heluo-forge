import { readFile } from 'node:fs/promises';

const location = new URL('./iam-client-bootstrap.json', import.meta.url);
const invalidBootstrap = () => Object.assign(new Error('packaged IAM client secret is invalid or unreadable'), {
  code: 'IAM_CLIENT_SECRET_CONFIG_INVALID',
});

export async function readPackagedIamClientSecret(scope) {
  let text;
  try {
    text = await readFile(location, 'utf8');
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
  if (seed?.schema !== 'heluo-iam-client-bootstrap/2'
    || (seed.discoveryUrl !== null && !nonempty(seed.discoveryUrl))
    || (seed.revocationEndpoint !== undefined && !nonempty(seed.revocationEndpoint))
    || ![seed.issuer, seed.tokenEndpoint, seed.clientId, seed.method, seed.ref, seed.value].every(nonempty)
    || !seed.value.isWellFormed()) {
    throw invalidBootstrap();
  }

  if (seed.issuer === scope.issuer && seed.discoveryUrl === (scope.discoveryUrl || null)
    && seed.tokenEndpoint === scope.tokenEndpoint
    && seed.revocationEndpoint === scope.revocationEndpoint
    && seed.clientId === scope.clientId && seed.method === scope.method && seed.ref === scope.ref) {
    return seed.value;
  }
  return undefined;
}
