// Header helpers for the contact worker. Kept apart from index.js so tests can import them.
export const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode(s)))}?=`);

// A display name for an address header. Plain ASCII is quoted so a comma or <address> stays text;
// anything else becomes an encoded word, which cannot add an address.
export function displayName(s) {
  if (!/^[\x20-\x7e]*$/.test(s)) return encodeHeader(s);
  const clean = s.replace(/[<>"\\]/g, '').trim();
  return clean ? `"${clean}"` : '';
}

export const replyTo = (name, email) => [displayName(name), `<${email}>`].filter(Boolean).join(' ');
