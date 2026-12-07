/** HTML that is already escaped, so `markup` interpolates it as it is. */
export class SafeHtml {
  readonly value: string;

  constructor(value: string) {
    this.value = value;
  }

  toString(): string {
    return this.value;
  }
}

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);
}

/**
 * A tagged template for email HTML: every interpolated value is escaped unless it is `SafeHtml`
 * (the result of another `markup` template). Arrays are joined; null, undefined and false print
 * nothing. (It is not called `html` so that Prettier leaves the markup exactly as written.)
 */
export function markup(strings: TemplateStringsArray, ...values: readonly unknown[]): SafeHtml {
  let out = strings[0] ?? '';
  values.forEach((value, index) => {
    out += render(value) + (strings[index + 1] ?? '');
  });
  return new SafeHtml(out);
}

function render(value: unknown): string {
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  if (value === null || value === undefined || value === false) return '';
  if (typeof value === 'string') return escapeHtml(value);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return escapeHtml(value.toString());
  }
  throw new TypeError('Only text, numbers and markup fragments can go into an email.');
}

/**
 * One kind of email. Features add their own (#15 invitations, #47 RSVPs, #55 lead
 * confirmations), each in its own module in `src/services/email/`, so wording and layout stay in
 * one place. `text` is the plain-text part; `body` is the HTML that goes inside the shared layout.
 */
export interface EmailTemplate<T> {
  /** Lowercase with dashes, for example `invitation`. Stored with each email. */
  readonly name: string;
  readonly subject: (data: T) => string;
  readonly text: (data: T) => string;
  readonly body: (data: T) => SafeHtml;
}

export interface RenderedEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export function renderEmail<T>(template: EmailTemplate<T>, data: T): RenderedEmail {
  const subject = template.subject(data);
  return {
    subject,
    text: `${template.text(data).trim()}\n\n-- \nTroupe\n`,
    html: layout(subject, template.body(data)).value,
  };
}

const PAGE_STYLE = [
  'margin:0',
  'padding:24px',
  'background:#f6f6f4',
  'color:#1c1c1a',
  "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
  'line-height:1.5',
].join(';');
const CARD_STYLE =
  'max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:24px';
const FOOTER_STYLE = 'max-width:560px;margin:16px auto 0;font-size:12px;color:#6b6b66';

/** The shared HTML frame: one centred column, system fonts, no images and no tracking. */
function layout(title: string, body: SafeHtml): SafeHtml {
  return markup`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
</head>
<body style="${PAGE_STYLE}">
<div style="${CARD_STYLE}">
${body}
</div>
<p style="${FOOTER_STYLE}">Sent by Troupe</p>
</body>
</html>
`;
}
