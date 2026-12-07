/**
 * Cleaning for text people type: names, titles, bios and stories. Every rule that stores text a
 * person wrote passes it through here first.
 */

/**
 * Characters that never belong in stored text: control characters (Postgres text cannot even
 * hold NUL), zero-width spaces and byte-order marks, and the bidirectional overrides that can make
 * a name read as something else. Tabs and line breaks are kept where `keepLines` is set.
 */
function isUnwanted(codePoint: number, keepLines: boolean): boolean {
  if (keepLines && (codePoint === 0x09 || codePoint === 0x0a)) return false;
  return (
    codePoint <= 0x1f ||
    (codePoint >= 0x7f && codePoint <= 0x9f) ||
    codePoint === 0x200b ||
    (codePoint >= 0x202a && codePoint <= 0x202e) ||
    (codePoint >= 0x2066 && codePoint <= 0x2069) ||
    codePoint === 0xfeff
  );
}

/**
 * Text that may span lines: well-formed, NFC-normalized, with `\r\n` made `\n` and the unwanted
 * characters above removed. Trimmed.
 */
export function cleanText(value: string): string {
  return strip(value, true).trim();
}

/** One line of text: cleaned, with every run of whitespace (line breaks too) made one space. */
export function cleanLine(value: string): string {
  // Tabs and line breaks are whitespace, so they become spaces here rather than disappearing.
  return strip(value, true).replace(/\s+/g, ' ').trim();
}

function strip(value: string, keepLines: boolean): string {
  const text = value.toWellFormed().normalize('NFC').replace(/\r\n?/g, '\n');
  return [...text].filter((char) => !isUnwanted(char.codePointAt(0) ?? 0, keepLines)).join('');
}

/** Length in characters as people count them (code points), not UTF-16 units. */
export function textLength(value: string): number {
  return [...value].length;
}
