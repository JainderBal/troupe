import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** The repository, whose Markdown is checked: every file but dependencies and build output. */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SKIPPED = new Set(['node_modules', '.git', 'dist', 'coverage', '.data']);

function markdownFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIPPED.has(entry.name)) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return markdownFiles(path);
    return entry.name.endsWith('.md') ? [path] : [];
  });
}

/** Inline links and images: `[text](target "title")`, the target maybe in `<…>`. */
const INLINE = /!?\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)/g;
/** Reference definitions: `[id]: target`. */
const REFERENCE = /^ {0,3}\[[^\]]+\]:\s*(?:<([^>\n]+)>|(\S+))/gm;

/** The targets a Markdown file links to, leaving out its code, where brackets are just text. */
function linkTargets(markdown: string): string[] {
  const prose = markdown
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '')
    .replace(/`[^`\n]*`/g, '');
  return [...prose.matchAll(INLINE), ...prose.matchAll(REFERENCE)].map(
    (match) => match[1] ?? match[2] ?? '',
  );
}

/**
 * Where a link points in the repository; null for a link it does not check: to the web or an
 * email address, to a heading in the same file, or out of the repository, such as GitHub's own
 * pages (`../../issues`).
 */
function linkedPath(file: string, target: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) return null;
  const [path = ''] = target.split('#');
  const resolved = resolve(dirname(file), decodeURIComponent(path));
  const fromRoot = relative(ROOT, resolved);
  if (fromRoot === '..' || fromRoot.startsWith(`..${sep}`)) return null;
  return resolved;
}

describe('the docs', () => {
  it('link only to files that exist', () => {
    const files = markdownFiles(ROOT);
    expect(files.map((file) => relative(ROOT, file))).toEqual(
      expect.arrayContaining(['README.md', join('docs', 'creator-guide-claude-code.md')]),
    );
    const broken = files.flatMap((file) =>
      linkTargets(readFileSync(file, 'utf8')).flatMap((target) => {
        const path = linkedPath(file, target);
        return path === null || existsSync(path) ? [] : [`${relative(ROOT, file)}: ${target}`];
      }),
    );
    expect(broken).toEqual([]);
  });

  it('are checked for every kind of link, and not in code', () => {
    const markdown = [
      'See [the guide](docs/guide.md#install) and ![a diagram](<docs/a b.png> "Flow").',
      '[ref]: ./CONTRIBUTING.md',
      'Inline `[not](a-link.md)` code.',
      '```md',
      '[also not](inside-a-fence.md)',
      '```',
    ].join('\n');
    expect(linkTargets(markdown)).toEqual([
      'docs/guide.md#install',
      'docs/a b.png',
      './CONTRIBUTING.md',
    ]);

    const readme = join(ROOT, 'README.md');
    expect(linkedPath(readme, 'docs/DESIGN.md#goals')).toBe(join(ROOT, 'docs', 'DESIGN.md'));
    for (const elsewhere of [
      'https://code.claude.com/docs/en/setup',
      'mailto:team@troupe.example',
      '#setup',
      '../../milestones',
    ]) {
      expect(linkedPath(readme, elsewhere)).toBeNull();
    }
  });
});
