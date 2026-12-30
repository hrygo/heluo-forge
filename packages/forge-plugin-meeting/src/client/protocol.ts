const ROOM_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
/** A meeting code as the service spells it is `A-Z0-9` in three groups of three; typed in any case and spacing, the dashes may be left out. */
const TYPED_CODE = /^[A-Z0-9]{3}-?[A-Z0-9]{3}-?[A-Z0-9]{3}$/u;
/** A full `http(s)` link embedded in multi-line invite text. */
const EMBEDDED_URL = /https?:\/\/[^\s<>()]+/giu;
/** A grouped meeting code inside pasted invite text (bounded so longer alphanumeric or dashed identifiers never match). */
const EMBEDDED_CODE = /(?<![A-Za-z0-9-])([A-Za-z0-9]{3}-[A-Za-z0-9]{3}-[A-Za-z0-9]{3})(?![A-Za-z0-9-])/u;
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

/** Extracts a valid meeting code from the `roomId` query parameter of an `http(s)` URL. */
function codeFromUrl(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  return codeOf(url.searchParams.get('roomId') ?? '');
}

/**
 * The meeting code in what someone typed or pasted: the code itself, an
 * invite link carrying it as `roomId`, or a multi-line invite message that
 * embeds either. Nothing else of a link is kept: the service the meeting is
 * on is the configured one.
 */
export function parseRoomInput(text: string): RoomInput {
  const value = text.trim();
  if (value === '') return { ok: false };
  const typed = codeOf(value);
  if (typed !== undefined) return { ok: true, roomId: typed };
  let isStandaloneUrl = false;
  try {
    new URL(value);
    isStandaloneUrl = true;
  } catch {
    // Not a standalone URL: may still be multi-line or labelled invite text.
  }
  if (isStandaloneUrl) {
    const directUrl = codeFromUrl(value);
    return directUrl === undefined ? { ok: false } : { ok: true, roomId: directUrl };
  }
  if (/[\s:：]/u.test(value)) {
    for (const match of value.matchAll(EMBEDDED_URL)) {
      const fromLink = codeFromUrl(match[0]);
      if (fromLink !== undefined) return { ok: true, roomId: fromLink };
    }
    const grouped = EMBEDDED_CODE.exec(value);
    if (grouped !== null) {
      const fromText = codeOf(grouped[1]);
      if (fromText !== undefined) return { ok: true, roomId: fromText };
    }
  }
  return { ok: false };
}

/** The link to paste to others: the service's own page with the code as `roomId`, as the web client writes it. */
export function inviteLink(serverUrl: string, roomId: string): string {
  return `${serverUrl}/?roomId=${encodeURIComponent(roomId)}`;
}

/** What gets put on the clipboard when copying a meeting invite. */
export function defaultInviteText(info: { sender: string; title: string; roomId: string; link: string }): string {
  const lines: string[] = [];
  if (info.sender !== '') lines.push(`${info.sender} 邀请你加入小原会议`);
  if (info.title !== '') lines.push(`会议主题：${info.title}`);
  lines.push(`会议号：${info.roomId}`);
  lines.push(`邀请链接：${info.link}`);
  return lines.join('\n');
}
