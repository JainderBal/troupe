import { LogoArt } from './mark';

const TINTS = ['#fdf0cf', '#fbe0d6', '#dcebfb', '#e2f1dc', '#efe2f7', '#fde6d2'] as const;

/** A steady pick from `TINTS` for an id, so a person keeps their colour everywhere. */
export function tintOf(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TINTS[hash % TINTS.length] ?? TINTS[0];
}

/** Someone's avatar. Until they pick a drawn one, it's Troupe's logo on their own colour. */
export function Avatar(props: {
  readonly id: string;
  readonly size?: 'xs' | 'md' | 'lg' | 'xl';
  readonly label?: string;
}) {
  return (
    <span
      className={`av ${props.size ?? 'md'}`}
      style={{ background: tintOf(props.id) }}
      role={props.label ? 'img' : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : true}
    >
      <svg viewBox="14 14 132 132" focusable="false">
        <LogoArt />
      </svg>
    </span>
  );
}
