import { HOST_CODES, MeetingFailure, isFailureCode } from './failures.ts';

export const API_PATH = '/api/forge-meeting';
/** The same marker the Host route asks for; a page that only arrived at the address does not send it. */
export const INTENT_HEADER = 'x-forge-meeting-request';
/** The Host may fetch the employee's profile before answering; past this the page stops waiting. */
const SESSION_TIMEOUT_MS = 10_000;

export interface Session {
  readonly displayName: string;
  readonly serverUrl: string;
}

function pageBase(): string | undefined {
  return typeof document === 'undefined' ? undefined : document.baseURI;
}

/**
 * The endpoint under the base of the page, the way the Host's own front-end
 * resolves its API paths: DSH may sit behind a reverse proxy that mounts it
 * under a path prefix, and a root-absolute path would lose the prefix. Without
 * a usable base — not in a page, or a base that is not an address — the path is
 * the caller's.
 */
export function apiUrl(path: string, base: string | undefined = pageBase()): string {
  if (typeof base !== 'string' || base === '') return path;
  try {
    const page = new URL(base);
    // A page addressed without a trailing slash would otherwise resolve away its last segment.
    if (!page.pathname.endsWith('/')) page.pathname += '/';
    return new URL(path.replace(/^\//u, ''), page).href;
  } catch {
    return path;
  }
}

/**
 * Asks the Host who is signed in and where the meeting service is. Any answer
 * but a complete one is a failure, and nothing of another shape is used.
 */
export async function readSession(fetchImpl: typeof fetch = globalThis.fetch): Promise<Session> {
  let response: Response;
  try {
    response = await fetchImpl(apiUrl(`${API_PATH}/session`), {
      headers: { [INTENT_HEADER]: '1' },
      cache: 'no-store',
      signal: AbortSignal.timeout(SESSION_TIMEOUT_MS),
    });
  } catch {
    throw new MeetingFailure('MEETING_HOST_UNAVAILABLE');
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const code = (body as { code?: unknown } | null)?.code;
  if (isFailureCode(code) && HOST_CODES.has(code)) throw new MeetingFailure(code);
  if (!response.ok) {
    throw new MeetingFailure(response.status === 401 || response.status === 403 ? 'MEETING_FORBIDDEN' : 'MEETING_HOST_UNAVAILABLE');
  }
  const { displayName, serverUrl } = (body ?? {}) as Partial<Session>;
  if (typeof displayName !== 'string' || displayName.trim() === ''
    || typeof serverUrl !== 'string' || !/^https?:\/\/\S+$/u.test(serverUrl)) {
    throw new MeetingFailure('MEETING_HOST_UNAVAILABLE');
  }
  return { displayName, serverUrl };
}
