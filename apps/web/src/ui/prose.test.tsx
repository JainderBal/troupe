import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Prose } from './prose';

const html = (text: string) => renderToStaticMarkup(<Prose text={text} />);

describe('Prose', () => {
  it('reads a heading right above its text as a heading', () => {
    expect(html('## The plan\nWe shoot on Friday.')).toBe(
      '<div class="prose"><h3>The plan</h3><p><span>We shoot on Friday.</span></p></div>',
    );
  });

  it('keeps lists, numbered lists and line breaks', () => {
    expect(html('Steps:\n1. Cut\n2. Grade\n- footage')).toBe(
      '<div class="prose"><p><span>Steps:</span></p><ol><li>Cut</li><li>Grade</li></ol>' +
        '<ul><li>footage</li></ul></div>',
    );
  });

  it('marks bold, italics, code and links inside a line', () => {
    expect(html('**Due** *Friday*, see `T-2` at https://example.com/a.')).toBe(
      '<div class="prose"><p><span><strong>Due</strong> <em>Friday</em>, see <code>T-2</code> at ' +
        '<a href="https://example.com/a" target="_blank" rel="noreferrer">https://example.com/a</a>.' +
        '</span></p></div>',
    );
  });

  it('never reads text as HTML', () => {
    expect(html('<img src=x onerror=alert(1)>')).toContain('&lt;img');
  });
});
