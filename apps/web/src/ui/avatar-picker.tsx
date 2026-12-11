import { AVATARS, TONES } from './art-draw';
import { drawPick, type Pick } from './avatar';

interface Character {
  readonly id: string;
  readonly name: string;
  readonly line: string;
}

const CHARACTERS = (AVATARS as readonly Character[]).filter((a) => a.id !== 'troupe');
const LOGO = (AVATARS as readonly Character[])[0];
const nameOf = (a: Character) => a.name.replace(/^The /, '').replace(/^./, (c) => c.toUpperCase());

/** The drawn avatars to pick from: the female or male version, a skin tone, and one of the characters. */
export function AvatarPicker(props: {
  readonly name: string;
  readonly handle: string | null;
  readonly pick: Pick | null;
  readonly onPick: (pick: Pick | null) => void;
}) {
  const { pick } = props;
  const tone = pick?.tone ?? 1;
  const version = pick?.version ?? 'f';
  const chosen = CHARACTERS.find((a) => a.id === pick?.character) ?? null;
  const shown: Pick = pick ?? { character: 'troupe', tone: 0, version: 'f' };
  return (
    <>
      <div className="ob-me">
        <span className="pc-art" dangerouslySetInnerHTML={{ __html: drawPick(shown, 'card') }} />
        <div className="ob-me-t">
          <p>
            <b>{props.name}</b> {props.handle && <span>@{props.handle}</span>}
          </p>
          <p>{chosen ? `${chosen.name}. ${chosen.line}` : (LOGO?.line ?? '')}</p>
        </div>
      </div>
      <div className="ob-bar">
        <div className="seg" role="group" aria-label="Version">
          {(
            [
              ['f', 'Female'],
              ['m', 'Male'],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              aria-pressed={version === v}
              disabled={!pick}
              onClick={() => pick && props.onPick({ ...pick, version: v })}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="pk-tones" role="radiogroup" aria-label="Skin tone">
          {(TONES as readonly string[]).map((c, i) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-label={`Skin tone ${i + 1} of ${TONES.length}`}
              aria-checked={i === tone}
              disabled={!pick}
              style={{ '--c': c } as React.CSSProperties}
              onClick={() => pick && props.onPick({ ...pick, tone: i })}
            />
          ))}
        </div>
        {!pick && <span className="ob-note">Pick a character first</span>}
      </div>
      <div className="ob-grid" role="radiogroup" aria-label="Avatars">
        <button
          type="button"
          role="radio"
          className="ob-o"
          aria-checked={!pick}
          onClick={() => props.onPick(null)}
        >
          <span
            className="pc-art"
            dangerouslySetInnerHTML={{
              __html: drawPick({ character: 'troupe', tone: 0, version: 'f' }, 'card'),
            }}
          />
          <span className="ob-o-n">Troupe’s logo</span>
        </button>
        {CHARACTERS.map((a) => (
          <button
            key={a.id}
            type="button"
            role="radio"
            className="ob-o"
            aria-checked={pick?.character === a.id}
            onClick={() => props.onPick({ character: a.id, tone, version })}
          >
            <span
              className="pc-art"
              dangerouslySetInnerHTML={{
                __html: drawPick({ character: a.id, tone, version }, 'card'),
              }}
            />
            <span className="ob-o-n">{nameOf(a)}</span>
          </button>
        ))}
      </div>
    </>
  );
}
