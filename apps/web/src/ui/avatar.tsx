import { useQueryClient } from '@tanstack/react-query';
import { artSVG } from './art-draw';
import { LogoArt } from './mark';

const TINTS = ['#fdf0cf', '#fbe0d6', '#dcebfb', '#e2f1dc', '#efe2f7', '#fde6d2'] as const;

/** A steady pick from `TINTS` for an id, so a person keeps their colour everywhere. */
export function tintOf(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TINTS[hash % TINTS.length] ?? TINTS[0];
}

export interface Pick {
  readonly character: string;
  readonly tone: number;
  readonly version: 'f' | 'm';
}

const PREFIX = 'troupe:avatar/';

/** The drawn avatar someone picked, which the API keeps as their avatar address: `troupe:avatar/<character>/<tone>/<f|m>`. */
export function pickOf(url: string | null | undefined): Pick | null {
  if (!url?.startsWith(PREFIX)) return null;
  const [character, tone, version] = url.slice(PREFIX.length).split('/');
  if (!character || (version !== 'f' && version !== 'm')) return null;
  return { character, tone: Number(tone) || 0, version };
}

export const pickUrl = (p: Pick) => `${PREFIX}${p.character}/${p.tone}/${p.version}`;

/** The drawing as SVG markup. `card` is the whole character; `head` the round crop. */
export function drawPick(p: Pick, crop: 'head' | 'card' = 'head'): string {
  return artSVG(p.character, p.tone, crop, p.version) as string;
}

interface Person {
  readonly userId?: string;
  readonly id?: string;
  readonly avatarUrl?: string | null;
}

/** The avatar address the app already has for someone, from your own profile or a project's members. */
function useKnownAvatar(id: string): string | null {
  const queryClient = useQueryClient();
  for (const [key, data] of queryClient.getQueriesData<unknown>({ queryKey: ['as'] })) {
    const last = key[key.length - 1];
    if (last === 'me') {
      const me = data as Person | undefined;
      if (me?.id === id) return me.avatarUrl ?? null;
    } else if (last === 'members') {
      const found = (data as { items?: Person[] } | undefined)?.items?.find((m) => m.userId === id);
      if (found) return found.avatarUrl ?? null;
    }
  }
  return null;
}

/** Someone's avatar: the character they drew, or Troupe's logo on their own colour until they pick one. */
export function Avatar(props: {
  readonly id: string;
  readonly url?: string | null;
  readonly size?: 'xs' | 'md' | 'lg' | 'xl';
  readonly label?: string;
}) {
  const known = useKnownAvatar(props.id);
  const pick = pickOf(props.url === undefined ? known : props.url);
  const a11y = {
    role: props.label ? 'img' : undefined,
    'aria-label': props.label,
    'aria-hidden': props.label ? undefined : true,
  } as const;
  if (pick) {
    return (
      <span
        className={`av ${props.size ?? 'md'}`}
        {...a11y}
        dangerouslySetInnerHTML={{ __html: drawPick(pick) }}
      />
    );
  }
  return (
    <span className={`av ${props.size ?? 'md'}`} style={{ background: tintOf(props.id) }} {...a11y}>
      <svg viewBox="14 14 132 132" focusable="false">
        <LogoArt />
      </svg>
    </span>
  );
}
