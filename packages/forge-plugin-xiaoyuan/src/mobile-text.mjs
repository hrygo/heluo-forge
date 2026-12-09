const label = String.raw`(?:\\[^\r\n]|[^[\]\\\r\n])*`;
const destination = String.raw`(?:\\[^\r\n]|[^()\\\r\n]|\([^()\r\n]*\))*`;
const link = String.raw`!?\[(${label})\]\((<[^>\r\n]*>|${destination})\)`;
const openLink = String.raw`!?\[(${label})(?:\\|\](?:\((<[^>\r\n]*>?|${destination}(?:\\|\([^()\r\n]*)?))?)?$`;

function isLocalDestination(value) {
  const target = value.trimStart();
  const href = target.startsWith('<') ? target.slice(1, target.indexOf('>')) : target.split(/\s/u, 1)[0];
  if (!/^[a-z][a-z\d+.-]*:/iu.test(href) || /^(?:file|sandbox|[a-z]):/iu.test(href)) return true;
  if (!/^https?:/iu.test(href)) return false;
  if (!/^https?:\/\//iu.test(href)) return true;
  const host = URL.parse(href)?.hostname.replace(/\.$/u, '');
  return !host || host === 'localhost' || host.endsWith('.localhost') || host === '[::1]'
    || host === '0.0.0.0' || /^127(?:\.\d+){3}$/u.test(host);
}

// Keeps only incomplete link syntax at a frame boundary so ordinary text can still be sent immediately.
export function createMobileTextFilter() {
  const marker = /\\[^\r\n]?|`+|~+|!?\[|!$/gu;
  const complete = new RegExp(link, 'uy');
  const incomplete = new RegExp(openLink, 'uy');
  let pending = '';
  let codeDelimiter = '';

  return (chunk, done = false) => {
    const text = pending + chunk;
    const parts = [];
    let start = 0;
    pending = '';
    marker.lastIndex = 0;
    for (let match; (match = marker.exec(text));) {
      const { index } = match;
      const token = match[0];
      const first = token[0];
      const codeMarker = first === '`' || first === '~';
      if (!done && marker.lastIndex === text.length && (token === '!' || token === '\\' || codeMarker)) {
        pending = text.slice(index);
        break;
      }
      if (codeMarker) {
        if (!codeDelimiter && (first === '`' || token.length >= 3)) codeDelimiter = token;
        else if (first === codeDelimiter[0] && (token === codeDelimiter
          || (codeDelimiter.length >= 3 && token.length > codeDelimiter.length))) codeDelimiter = '';
        continue;
      }
      if (first === '\\') {
        if (codeDelimiter) marker.lastIndex = index + 1;
        continue;
      }
      if (codeDelimiter) continue;

      complete.lastIndex = index;
      const matchLink = complete.exec(text);
      if (matchLink) {
        if (isLocalDestination(matchLink[2])) {
          parts.push(text.slice(start, index), matchLink[1] || '本地文件');
          start = complete.lastIndex;
        }
        marker.lastIndex = complete.lastIndex;
        continue;
      }
      incomplete.lastIndex = index;
      const unfinished = incomplete.exec(text);
      if (unfinished) {
        if (!done) pending = text.slice(index);
        else if (unfinished[2] !== undefined && isLocalDestination(unfinished[2])) {
          parts.push(text.slice(start, index), unfinished[1] || '本地文件');
          start = text.length;
        }
        break;
      }
    }
    parts.push(text.slice(start, text.length - pending.length));
    return parts.join('');
  };
}

export function mobileReplyText(text) {
  return createMobileTextFilter()(text, true);
}
