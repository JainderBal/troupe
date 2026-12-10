/**
 * Scrubbing (#59): what is taken out of an error before it leaves the process for the error
 * tracker. Errors should hold no personal data in the first place; this is the second line.
 */

/** A URL keeps its scheme, host and path; its query and fragment can hold tickets and tokens. */
const URL_TAIL = /(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const CREDENTIALS = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
/** `password=…`, `"token": "…"` and the like; a credential with its scheme is handled above. */
const KEYED_SECRET =
  /\b(passw(?:or)?d|secret|token|api[_-]?key|authorization|signature|dsn|cookie)(["']?\s*[:=]\s*["']?)(?!(?:Bearer|Basic)\s|\[redacted\])[^\s"',;&]+/gi;
/** Keys whose shape is known: Stripe's, Resend's, Anthropic's, agent tokens and webhook secrets. */
const KNOWN_KEY =
  /\b(?:(?:sk|rk|pk)_(?:test|live)_[A-Za-z0-9]+|whsec_[A-Za-z0-9+/=]+|re_[A-Za-z0-9_]+|sk-ant-[A-Za-z0-9_-]+|trp_[A-Za-z0-9_]+)/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** Long runs of letters and digits mixed, such as a page's token; a long name has no digits. */
const LONG_RUN = /[A-Za-z0-9_-]{20,}/g;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const IPV6_CANDIDATE = /(?<![\w:])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?![\w:])/gi;

export function scrubText(text: string): string {
  return text
    .replace(URL_TAIL, '$1')
    .replace(EMAIL, '[email]')
    .replace(CREDENTIALS, '$1 [redacted]')
    .replace(KEYED_SECRET, '$1$2[redacted]')
    .replace(KNOWN_KEY, '[redacted]')
    .replace(UUID, '[id]')
    .replace(LONG_RUN, (run) => (/\d/.test(run) && /[A-Za-z]/.test(run) ? '[token]' : run))
    .replace(IPV4, '[ip]')
    .replace(IPV6_CANDIDATE, (candidate) =>
      candidate.includes('::') || candidate.split(':').length >= 5 ? '[ip]' : candidate,
    );
}

/**
 * A source file's path as a report shows it: relative to the app's folder, and with any home
 * folder, which names the person whose machine it is, shortened to `~`.
 */
export function scrubPath(path: string, appRoot: string): string {
  const plain = path.replace(/^file:\/\//, '');
  const relative = plain.startsWith(`${appRoot}/`) ? plain.slice(appRoot.length + 1) : plain;
  return relative.replace(/^\/(?:Users|home)\/[^/]+\//, '~/');
}
