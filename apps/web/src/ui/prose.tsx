import type { ReactNode } from 'react';

/**
 * Text someone wrote, with the little markdown people and Claude Code use: `#`–`###` headings,
 * `- `/`* `/`1. ` lists and paragraphs, each on its own line; `**bold**`, `*italic*`, `` `code` ``
 * and links inside a line. Everything else stays plain text: nothing is ever read as HTML.
 */
export function Prose(props: { readonly text: string; readonly className?: string }) {
  const blocks: ReactNode[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (para.length > 0) {
      const lines = para;
      blocks.push(
        <p key={blocks.length}>
          {lines.map((line, i) => (
            <span key={i}>
              {i > 0 && <br />}
              {inline(line)}
            </span>
          ))}
        </p>,
      );
      para = [];
    }
    if (list) {
      const items = list.items.map((item, i) => <li key={i}>{inline(item)}</li>);
      blocks.push(
        list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>,
      );
      list = null;
    }
  };
  for (const raw of props.text.split('\n')) {
    const line = raw.trim();
    const heading = /^#{1,3}\s+(.*)$/.exec(line);
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    const numbered = /^\d+[.)]\s+(.*)$/.exec(line);
    if (!line) {
      flush();
    } else if (heading) {
      flush();
      blocks.push(<h3 key={blocks.length}>{inline(heading[1]!)}</h3>);
    } else if (bullet || numbered) {
      const ordered = !bullet;
      if (para.length > 0 || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]!);
    } else {
      if (list) flush();
      para.push(line);
    }
  }
  flush();
  return <div className={props.className ? `prose ${props.className}` : 'prose'}>{blocks}</div>;
}

const INLINE =
  /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]|\*[^*\s][^*]*\*)/g;

/** One line's inline marks, as React nodes. */
function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`')) return <code key={i}>{part.slice(1, -1)}</code>;
    const link = /^\[([^\]]+)\]\((.+)\)$/.exec(part);
    if (link)
      return (
        <a key={i} href={link[2]} target="_blank" rel="noreferrer">
          {link[1]}
        </a>
      );
    if (part.startsWith('http'))
      return (
        <a key={i} href={part} target="_blank" rel="noreferrer">
          {part}
        </a>
      );
    return <em key={i}>{part.slice(1, -1)}</em>;
  });
}

/** Where a video link plays, for its caption. */
export function videoPlatform(url: string): string | null {
  if (/youtube\.com\/shorts/i.test(url)) return 'YouTube Shorts';
  if (/tiktok\.com/i.test(url)) return 'TikTok';
  if (/instagram\.com/i.test(url)) return 'Instagram';
  if (/youtube\.com|youtu\.be/i.test(url)) return 'YouTube';
  if (/vimeo\.com/i.test(url)) return 'Vimeo';
  return null;
}
