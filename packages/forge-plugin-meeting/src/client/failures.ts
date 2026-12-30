/** Why something did not happen, as the interface states it. Each has a line of its own in both dictionaries. */
export type FailureCode =
  | 'MEETING_IAM_REQUIRED'
  | 'MEETING_CONFIG_INCOMPLETE'
  | 'MEETING_AUTH_REQUIRED'
  | 'MEETING_FORBIDDEN'
  | 'MEETING_HOST_UNAVAILABLE'
  | 'MEETING_BAD_REQUEST'
  | 'MEETING_SERVER_UNREACHABLE'
  | 'MEETING_ROOM_FULL'
  | 'MEETING_JOIN_TIMEOUT'
  | 'MEETING_SIGNAL_TIMEOUT'
  | 'MEETING_SERVER_ERROR'
  | 'MEETING_BAD_INPUT'
  | 'MEETING_SHARE_BUSY'
  | 'MEETING_SHARE_UNSUPPORTED'
  | 'MEETING_SHARE_CANCELLED'
  | 'MEETING_SHARE_CANCELLED_MAC'
  | 'MEETING_MEDIA_FAILED'
  | 'MEETING_MEDIA_UNAVAILABLE'
  | 'MEETING_DISCONNECTED'
  | 'MEETING_RECONNECTED'
  | 'MEETING_SHARE_ENDED'
  | 'MEETING_SHARE_ENDED_DISCONNECT'
  | 'MEETING_LEFT'
  | 'MEETING_FAILED';

export const FAILURE_CODES: ReadonlySet<string> = new Set<FailureCode>([
  'MEETING_IAM_REQUIRED', 'MEETING_CONFIG_INCOMPLETE', 'MEETING_AUTH_REQUIRED', 'MEETING_FORBIDDEN',
  'MEETING_HOST_UNAVAILABLE', 'MEETING_BAD_REQUEST', 'MEETING_SERVER_UNREACHABLE', 'MEETING_ROOM_FULL',
  'MEETING_JOIN_TIMEOUT', 'MEETING_SIGNAL_TIMEOUT', 'MEETING_SERVER_ERROR', 'MEETING_BAD_INPUT',
  'MEETING_SHARE_BUSY', 'MEETING_SHARE_UNSUPPORTED', 'MEETING_SHARE_CANCELLED', 'MEETING_SHARE_CANCELLED_MAC',
  'MEETING_MEDIA_FAILED', 'MEETING_MEDIA_UNAVAILABLE', 'MEETING_DISCONNECTED', 'MEETING_RECONNECTED',
  'MEETING_SHARE_ENDED', 'MEETING_SHARE_ENDED_DISCONNECT', 'MEETING_LEFT', 'MEETING_FAILED',
]);

/** The codes the Host endpoint answers with, as `errors.mjs` names them. */
export const HOST_CODES: ReadonlySet<string> = new Set([
  'MEETING_IAM_REQUIRED', 'MEETING_CONFIG_INCOMPLETE', 'MEETING_AUTH_REQUIRED', 'MEETING_FORBIDDEN',
  'MEETING_HOST_UNAVAILABLE', 'MEETING_BAD_REQUEST',
]);

/** The employee is no longer proved, or the service address is gone: nothing may continue on that. */
export const IDENTITY_LOST: ReadonlySet<FailureCode> = new Set<FailureCode>([
  'MEETING_IAM_REQUIRED', 'MEETING_CONFIG_INCOMPLETE', 'MEETING_AUTH_REQUIRED', 'MEETING_FORBIDDEN',
]);

/** A failure to show, with the words of the dictionary filled in by `params`. */
export class MeetingFailure extends Error {
  readonly code: FailureCode;
  readonly params: Record<string, string> | undefined;

  constructor(code: FailureCode, params?: Record<string, string>) {
    super(code);
    this.name = 'MeetingFailure';
    this.code = code;
    this.params = params;
  }
}

export function isFailureCode(value: unknown): value is FailureCode {
  return typeof value === 'string' && FAILURE_CODES.has(value);
}

/** Any thrown value as the interface states it: one of ours as is, anything else as a failure to retry. */
export function failureOf(error: unknown): MeetingFailure {
  return error instanceof MeetingFailure ? error : new MeetingFailure('MEETING_FAILED');
}

/** A failure to wait longer than `ms`: `promise` settled in time, or `code`. The timer does not keep the page alive. */
export function within<T>(ms: number, promise: Promise<T>, code: FailureCode = 'MEETING_JOIN_TIMEOUT'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new MeetingFailure(code)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}
