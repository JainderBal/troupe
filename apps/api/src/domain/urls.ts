/**
 * Links people type for others to open: a creator's profile links (#12), a vendor's site (#20),
 * a project's pitch video (#90).
 * The web app renders them as links, so only whole https URLs to a named site get through: never
 * `javascript:`, `data:` or plain http, a bare address, or a user name and password.
 */

export const MAX_URL_LENGTH = 500;

/** Why a link was refused, for the person who typed it. */
export interface UrlProblem {
  readonly code: 'url_too_long' | 'url_invalid' | 'url_not_https';
  readonly message: string;
}

/**
 * Checks a link to a website, of at most `maxLength` characters.
 *
 * @returns the URL in its normalized form (`https://Example.com` becomes `https://example.com/`),
 *   or why it was refused
 */
export function checkWebUrl(
  value: string,
  maxLength = MAX_URL_LENGTH,
): { readonly url: string } | UrlProblem {
  const text = value.trim();
  if (text.length > maxLength) {
    return { code: 'url_too_long', message: `A link has at most ${maxLength} characters.` };
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { code: 'url_invalid', message: 'Enter the whole link, starting with https://.' };
  }
  if (url.protocol !== 'https:') {
    return { code: 'url_not_https', message: 'Use a secure link, starting with https://.' };
  }
  if (url.username !== '' || url.password !== '') {
    return { code: 'url_invalid', message: 'A link cannot hold a user name or password.' };
  }
  const host = hostOf(url);
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.startsWith('[')) {
    return { code: 'url_invalid', message: "Use the site's name, not an address." };
  }
  return { url: url.href };
}

/** A URL's host name, without the trailing dot of a fully qualified name. */
export function hostOf(url: URL): string {
  return url.hostname.replace(/\.$/, '');
}
