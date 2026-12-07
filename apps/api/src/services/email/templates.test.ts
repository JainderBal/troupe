import { describe, expect, it } from 'vitest';
import { type EmailTemplate, escapeHtml, markup, renderEmail, SafeHtml } from './templates.js';

const welcome: EmailTemplate<{ name: string; items: string[] }> = {
  name: 'welcome',
  subject: ({ name }) => `Welcome, ${name}`,
  text: ({ name }) => `Hi ${name},\n\nWelcome aboard.\n`,
  body: ({ name, items }) =>
    markup`<p>Hi ${name},</p><ul>${items.map((item) => markup`<li>${item}</li>`)}</ul>`,
};

describe('email templates', () => {
  it('escapes interpolated text but keeps nested markup fragments', () => {
    expect(escapeHtml(`<a href="x">Tom & Jerry's</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;',
    );
    const fragment = markup`<b>${'<script>'}</b>`;
    expect(fragment).toBeInstanceOf(SafeHtml);
    expect(markup`<p>${fragment}${null}${undefined}${false}${3}${true}${10n}</p>`.toString()).toBe(
      '<p><b>&lt;script&gt;</b>3true10</p>',
    );
    expect(() => markup`${{ not: 'text' }}`).toThrow(TypeError);
  });

  it('renders the subject, a signed plain-text part and the HTML inside the layout', () => {
    const rendered = renderEmail(welcome, { name: 'Ada <3', items: ['Brief', 'Split'] });
    expect(rendered.subject).toBe('Welcome, Ada <3');
    expect(rendered.text).toBe('Hi Ada <3,\n\nWelcome aboard.\n\n-- \nTroupe\n');
    expect(rendered.html.startsWith('<!doctype html>\n<html lang="en">')).toBe(true);
    expect(rendered.html).toContain('<title>Welcome, Ada &lt;3</title>');
    expect(rendered.html).toContain(
      '\n<p>Hi Ada &lt;3,</p><ul><li>Brief</li><li>Split</li></ul>\n</div>',
    );
  });
});
