/**
 * Text someone wrote, with the little markdown the pitch editor offers: `## ` headings, `- ` lists
 * and paragraphs. Everything else stays as plain text.
 */
export function Prose(props: { readonly text: string }) {
  const blocks = props.text
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);
  return (
    <div className="prose">
      {blocks.map((block, i) => {
        if (block.startsWith('## ')) return <h3 key={i}>{block.slice(3)}</h3>;
        const lines = block.split('\n');
        if (lines.every((line) => line.startsWith('- '))) {
          return (
            <ul key={i}>
              {lines.map((line, j) => (
                <li key={j}>{line.slice(2)}</li>
              ))}
            </ul>
          );
        }
        return <p key={i}>{block}</p>;
      })}
    </div>
  );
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
