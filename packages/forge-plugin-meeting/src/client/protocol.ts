const ROOM_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
/** A meeting code as the service spells it is `A-Z0-9` in three groups of three; typed in any case and spacing, the dashes may be left out. */
const TYPED_CODE = /^[A-Z0-9]{3}-?[A-Z0-9]{3}-?[A-Z0-9]{3}$/u;
/** Shown to the person as what a code looks like; not a real meeting. */
export const ROOM_ID_EXAMPLE = 'ABC-123-DEF';

/** Fills bytes uniformly; `crypto.getRandomValues` unless a test hands in its own. */
export type RandomBytes = (bytes: Uint8Array) => Uint8Array;

/** A new meeting code: nine characters of the alphabet in three groups. */
export function createRoomId(random: RandomBytes = (bytes) => crypto.getRandomValues(bytes)): string {
  const bytes = random(new Uint8Array(9));
  const chars = Array.from(bytes, (byte) => ROOM_ALPHABET[byte % ROOM_ALPHABET.length]);
  return [chars.slice(0, 3), chars.slice(3, 6), chars.slice(6, 9)].map((group) => group.join('')).join('-');
}

export type RoomInput = { ok: true; roomId: string } | { ok: false };

function normalizeCode(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/gu, '');
}

/** The code in `value` in the service's spelling, or undefined when it is not one: typed in any case and spacing. */
function codeOf(value: string): string | undefined {
  const typed = normalizeCode(value);
  if (!TYPED_CODE.test(typed)) return undefined;
  const plain = typed.replaceAll('-', '');
  return `${plain.slice(0, 3)}-${plain.slice(3, 6)}-${plain.slice(6, 9)}`;
}

/**
 * The meeting code in what someone typed or pasted: the code itself, or an
 * invite link carrying it as `roomId`. Nothing else of a link is kept: the
 * service the meeting is on is the configured one.
 */
export function parseRoomInput(text: string): RoomInput {
  const value = text.trim();
  if (value === '') return { ok: false };
  const typed = codeOf(value);
  if (typed !== undefined) return { ok: true, roomId: typed };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false };
  const fromLink = codeOf(url.searchParams.get('roomId') ?? '');
  return fromLink === undefined ? { ok: false } : { ok: true, roomId: fromLink };
}

/** The link to paste to others: the service's own page with the code as `roomId`, as the web client writes it. */
export function inviteLink(serverUrl: string, roomId: string): string {
  return `${serverUrl}/?roomId=${encodeURIComponent(roomId)}`;
}
