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

/** The sign-in page's title and lead, from what the person came to do. */
export function whyYouCame(next: string): { readonly title: string; readonly lead: string } {
  if (/^\/p\/[^?]+\?apply=/.test(next))
    return {
      title: 'Sign in to send your application',
      lead: 'Then you add your name and avatar, and your application goes to the organizer.',
    };
  if (next.startsWith('/p/'))
    return { title: 'Sign in to Troupe', lead: 'Then you’re back on the project page.' };
  if (next.startsWith('/new'))
    return {
      title: 'Sign in to pitch a project',
      lead: 'Your draft saves as you go. Nobody sees the page until you open it.',
    };
  if (next.startsWith('/invitations'))
    return {
      title: 'Sign in to accept the invite',
      lead: 'New to Troupe? The same buttons make your account.',
    };
  return { title: 'Sign in to Troupe', lead: 'Then you’re back where you were going.' };
}
