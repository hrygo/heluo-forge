const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/u;

function unavailable() {
  return Object.assign(new Error('the Coremail Actions variable is unavailable'), { code: 'COREMAIL_BUILD_CONFIG' });
}

/** Read the approved environment's value inside the process, after the runner logs the step. */
export async function coremailActionsInput(name, env = process.env, fetchInput = fetch) {
  if (env.GITHUB_ACTIONS !== 'true') return env[name];

  const { GITHUB_REPOSITORY: repository, GITHUB_SERVER_URL: server,
    HELUO_COREMAIL_ACTIONS_ENVIRONMENT: environment, HELUO_COREMAIL_ACTIONS_READ_TOKEN: token } = env;
  if (server !== 'https://github.com' || !REPOSITORY.test(repository ?? '') || !environment || !token
      || env[name] !== undefined) throw unavailable();

  try {
    const url = `https://api.github.com/repos/${repository}/environments/${encodeURIComponent(environment)}/variables/${name}`;
    const response = await fetchInput(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
    });
    if (response.status !== 200) throw unavailable();
    const { name: responseName, value } = await response.json();
    if (responseName !== name || typeof value !== 'string' || value.length === 0 || /[\s\p{Cc}]/u.test(value)) {
      throw unavailable();
    }
    return value;
  } catch {
    throw unavailable();
  }
}
