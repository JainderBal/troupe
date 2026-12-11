/**
 * Where to go after signing in, from a `?next=` value: a path on this site, never another site
 * (`//evil.example` or `https://…`), so a link can't send someone elsewhere once they sign in.
 */
export function safeNext(raw: string | null | undefined, fallback = '/'): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\'))
    return fallback;
  try {
    const url = new URL(raw, 'https://troupe.invalid');
    return url.origin === 'https://troupe.invalid'
      ? `${url.pathname}${url.search}${url.hash}`
      : fallback;
  } catch {
    return fallback;
  }
}

/** The sign-in page's address, coming back to `path` afterwards. */
export function signInPath(path: string): string {
  return path === '/' ? '/sign-in' : `/sign-in?next=${encodeURIComponent(path)}`;
}
