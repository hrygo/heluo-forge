import { MeetingError } from './errors.mjs';

const nonempty = (value) => typeof value === 'string' && value.trim() !== '';
/** The name other participants see: the account's name, else its subject, kept short. */
const DISPLAY_NAME_LIMIT = 64;

/**
 * The employee the IAM service proves right now, or null. Nothing stands in for
 * an absent, stopped or unready IAM service: the session and the view both have
 * to say signed in, and a read that throws proves nothing.
 */
function signedIn(getIam) {
  try {
    const iam = getIam();
    const session = iam?.getSession?.();
    const { issuer, subject } = session?.principal ?? {};
    const view = iam?.getView?.();
    if (session?.status !== 'ready' || session.signedIn !== true || !nonempty(issuer) || !nonempty(subject)
      || view?.state !== 'ready' || view.signedIn !== true) return null;
    return { iam, issuer, subject, name: view.identity?.name };
  } catch {
    return null;
  }
}

const displayName = (name, subject) => (nonempty(name) ? name.trim() : String(subject).trim()).slice(0, DISPLAY_NAME_LIMIT);

/**
 * The employee a meeting is joined as. The name is the one of the signed-in
 * account; a restored sign-in may have no profile in memory, so it is asked for
 * once, and the session is read again afterwards: the answer belongs to the
 * session that was asked. Without a name the account's subject stands in.
 *
 * @param {() => any} getIam
 * @returns {Promise<{displayName: string}>}
 */
export async function requireEmployee(getIam) {
  const before = signedIn(getIam);
  if (before === null) throw new MeetingError('MEETING_IAM_REQUIRED');
  if (nonempty(before.name) || typeof before.iam.resolveIdentityProfile !== 'function') {
    return { displayName: displayName(before.name, before.subject) };
  }
  let name;
  try {
    name = (await before.iam.resolveIdentityProfile())?.name;
  } catch {
    // The profile could not be fetched; the account's subject stands in.
  }
  const after = signedIn(getIam);
  if (after === null || after.iam !== before.iam || after.issuer !== before.issuer || after.subject !== before.subject) {
    throw new MeetingError('MEETING_IAM_REQUIRED');
  }
  return { displayName: displayName(name, before.subject) };
}
