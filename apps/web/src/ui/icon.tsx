import { ICONS, type IconName } from './icons';

/** One of the prototype's icons, 16px with a 1.5px line, in the text colour. */
export function Icon(props: { readonly name: IconName }) {
  return (
    <i data-i={props.name}>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.25}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        // The icons are constants drawn into this file's module, never text from anyone.
        dangerouslySetInnerHTML={{ __html: ICONS[props.name] }}
      />
    </i>
  );
}
