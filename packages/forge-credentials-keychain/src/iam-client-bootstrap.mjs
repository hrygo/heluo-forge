import { readFile } from 'node:fs/promises';

const location = new URL('./iam-client-bootstrap.json', import.meta.url);
const invalidBootstrap = () => Object.assign(new Error('packaged IAM client secret is invalid or unreadable'), {
  code: 'IAM_CLIENT_SECRET_CONFIG_INVALID',
});
const nonempty = (value) => typeof value === 'string' && value.length > 0;

export function isPackagedIamBinding(binding) {
  return (binding?.discoveryUrl === null || nonempty(binding?.discoveryUrl))
    && nonempty(binding?.tokenEndpoint)
    && (binding.revocationEndpoint === undefined || nonempty(binding.revocationEndpoint));
}

export function matchesPackagedIamBinding(binding, scope) {
  return binding.discoveryUrl === (scope.discoveryUrl ?? null)
    && binding.tokenEndpoint === scope.tokenEndpoint
    && binding.revocationEndpoint === scope.revocationEndpoint;
}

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
  if (seed?.schema !== 'heluo-iam-client-bootstrap/2'
    || !isPackagedIamBinding(seed)
    || ![seed.issuer, seed.clientId, seed.method, seed.ref].every(nonempty)
    || !(nonempty(seed.value) && seed.value.isWellFormed())) {
    throw invalidBootstrap();
  }

  if (seed.issuer === scope.issuer && matchesPackagedIamBinding(seed, scope)
    && seed.clientId === scope.clientId && seed.method === scope.method && seed.ref === scope.ref) {
    const { value, discoveryUrl, tokenEndpoint, revocationEndpoint } = seed;
    return { value, bootstrap: { discoveryUrl, tokenEndpoint, ...(revocationEndpoint === undefined ? {} : { revocationEndpoint }) } };
  }
  return undefined;
}
