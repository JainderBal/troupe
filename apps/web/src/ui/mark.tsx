const INK = '#151515';

/** Troupe's logo: three dots over a smile. Until someone picks an avatar, it is theirs too. */
export function LogoArt() {
  const dot = (cx: number, cy: number, fill: string) => (
    <circle cx={cx} cy={cy} r={14.5} fill={fill} stroke={INK} strokeWidth={2.6} />
  );
  return (
    <>
      {dot(46, 72, '#f2c14e')}
      {dot(80, 52, '#e4572e')}
      {dot(114, 72, '#79aee8')}
      <path
        d="M38 104c22 19 62 19 84 0"
        fill="none"
        stroke={INK}
        strokeWidth={10}
        strokeLinecap="round"
      />
    </>
  );
}

/** The logo in its rounded square, as next to the word troupe. */
export function Mark() {
  return (
    <span className="mark" aria-hidden="true">
      <svg viewBox="14 14 132 132" focusable="false">
        <LogoArt />
      </svg>
    </span>
  );
}
