/* eslint-disable */
// @ts-nocheck
// The drawn avatars, carried over from the prototype as they are: 18 characters, each in a female (f) and a male (m) version, in five skin tones.
const TONES = ['#f6d2b8', '#e8b996', '#c98e63', '#a06a45', '#6f472f'];
// The avatars to pick from (would be new). Each comes with one sentence that sums it up, and in a female (f)
// and a male (m) version: f and m say what changes, mostly hair, lashes and facial hair. Until someone picks one,
// their avatar is Troupe's logo.
const AVATARS = [
  {
    id: 'troupe',
    name: 'Troupe',
    line: 'Still deciding, so the logo stands in.',
    accent: '#e4572e',
  },
  {
    id: 'editor',
    name: 'The editor',
    line: 'Promised the last cut three cuts ago.',
    accent: '#4f86f7',
    skin: TONES[0],
    hair: 'messy',
    hc: '#3a2a20',
    mood: 'tired',
    outfit: 'tee',
    shirt: '#2b2b2b',
    wear: ['neckphones'],
    prop: 'timeline',
    extra: ['bags'],
    f: { hair: 'long', lashes: true },
    m: { extra: ['bags', 'stubble'] },
  },
  {
    id: 'writer',
    name: 'The writer',
    line: 'Rewrote the hook nine times, then kept the first.',
    accent: '#f2c14e',
    skin: TONES[3],
    hair: 'curly',
    hc: '#1f1a17',
    mood: 'smug',
    outfit: 'shirt',
    shirt: '#ececec',
    wear: ['pencil'],
    prop: 'page',
    f: { lashes: true, earrings: true },
    m: { beard: true },
  },
  {
    id: 'camera',
    name: 'The camera person',
    line: 'Shot everything in 4K, including the floor.',
    accent: '#e5484d',
    skin: TONES[2],
    hair: 'short',
    hc: '#2a211c',
    mood: 'focus',
    outfit: 'tee',
    shirt: '#6f6f6f',
    wear: ['cap'],
    prop: 'camcorder',
    f: { hair: 'pony', lashes: true },
    m: {},
  },
  {
    id: 'host',
    name: 'The host',
    line: 'Nails every take, usually around take thirty.',
    accent: '#f06fa4',
    skin: TONES[1],
    hair: 'slick',
    hc: '#e2c16b',
    mood: 'grin',
    outfit: 'blazer',
    shirt: '#f06fa4',
    prop: 'mic',
    f: { hair: 'long', lashes: true, earrings: true },
    m: {},
  },
  {
    id: 'thumbs',
    name: 'The thumbnail maker',
    line: 'Made fourteen thumbnails, and the first one won.',
    accent: '#ff6f61',
    skin: TONES[0],
    hair: 'swoop',
    hc: '#7a4a2a',
    mood: 'wow',
    outfit: 'hoodie',
    shirt: '#bdbdbd',
    prop: 'thumb',
    f: { hair: 'bob', lashes: true },
    m: {},
  },
  {
    id: 'sound',
    name: 'The sound person',
    line: 'Fixed a noise you’ll never know was there.',
    accent: '#1fa39a',
    skin: TONES[4],
    hair: 'buzz',
    hc: '#1a1614',
    mood: 'calm',
    outfit: 'tee',
    shirt: '#4a4a4a',
    wear: ['phones'],
    prop: 'boom',
    beard: true,
    f: { hair: 'bun', beard: false, lashes: true },
    m: {},
  },
  {
    id: 'animator',
    name: 'The animator',
    line: 'Twelve frames a second, and about one second a day.',
    accent: '#8b6cf0',
    skin: TONES[1],
    hair: 'bun',
    hc: '#a0522d',
    mood: 'focus',
    outfit: 'tee',
    shirt: '#ececec',
    wear: ['stylus'],
    prop: 'tablet',
    extra: ['freckles'],
    f: { lashes: true },
    m: { hair: 'short' },
  },
  {
    id: 'designer',
    name: 'The designer',
    line: 'Moved it two pixels left, and now it’s perfect.',
    accent: '#8cc63f',
    skin: TONES[2],
    hair: 'bob',
    hc: '#1f1a17',
    mood: 'smile',
    outfit: 'turtle',
    shirt: '#2b2b2b',
    wear: ['glasses'],
    prop: 'swatches',
    f: { lashes: true },
    m: { hair: 'swoop' },
  },
  {
    id: 'organizer',
    name: 'The organizer',
    line: 'Has a schedule for the schedules.',
    accent: '#46b5e8',
    skin: TONES[3],
    hair: 'pony',
    hc: '#2a1d17',
    mood: 'smile',
    outfit: 'shirt',
    shirt: '#fff',
    wear: ['headset'],
    prop: 'clipboard',
    f: { lashes: true },
    m: { hair: 'short' },
  },
  {
    id: 'coder',
    name: 'The coder',
    line: 'Ships it at midnight and fixes it by breakfast.',
    accent: '#3fa35b',
    skin: TONES[2],
    hair: 'short',
    hc: '#2a211c',
    mood: 'smug',
    outfit: 'hoodie',
    shirt: '#6f6f6f',
    wear: ['beanie', 'squares'],
    hat: '#4a4a4a',
    prop: 'code',
    extra: ['stubble'],
    f: { hair: 'long', extra: [], lashes: true },
    m: {},
  },
  {
    id: 'cook',
    name: 'The cook',
    line: 'Measures with their heart, not with cups.',
    accent: '#e5484d',
    skin: TONES[4],
    hair: 'short',
    hc: '#1a1614',
    mood: 'grin',
    outfit: 'apron',
    shirt: '#bdbdbd',
    inner: '#fff',
    wear: ['bandana'],
    prop: 'pot',
    f: { hair: 'pony', lashes: true },
    m: {},
  },
  {
    id: 'baker',
    name: 'The baker',
    line: 'The dough needs one more day, and so does the edit.',
    accent: '#e0a43c',
    skin: TONES[1],
    hair: 'short',
    hc: '#5a4032',
    mood: 'calm',
    outfit: 'jacket',
    shirt: '#fff',
    wear: ['chef'],
    prop: 'loaf',
    extra: ['flour'],
    moustache: true,
    f: { hair: 'long', moustache: false, lashes: true },
    m: {},
  },
  {
    id: 'musician',
    name: 'The musician',
    line: 'Wrote a four-minute intro for a one-minute video.',
    accent: '#ff8a1f',
    skin: TONES[3],
    hair: 'long',
    hc: '#1f1a17',
    mood: 'calm',
    outfit: 'tee',
    shirt: '#2b2b2b',
    prop: 'guitar',
    f: { lashes: true },
    m: { beard: true },
  },
  {
    id: 'illustrator',
    name: 'The illustrator',
    line: 'Drew the whole storyboard on the back of a receipt.',
    accent: '#a34ea8',
    skin: TONES[1],
    hair: 'short',
    hc: '#4a2e22',
    mood: 'smile',
    outfit: 'tee',
    shirt: '#ececec',
    wear: ['beret'],
    prop: 'sketch',
    extra: ['blush'],
    f: { hair: 'bob', lashes: true },
    m: { extra: ['blush', 'stubble'] },
  },
  {
    id: 'researcher',
    name: 'The researcher',
    line: 'Has forty tabs open, and every one of them matters.',
    accent: '#ffd23f',
    skin: TONES[2],
    mood: 'smile',
    outfit: 'tee',
    shirt: '#6f6f6f',
    wear: ['hijab', 'glasses'],
    scarf: '#5b6472',
    prop: 'papers',
    f: { lashes: true },
    m: { hair: 'short', hc: '#2a211c', wear: ['glasses'], beard: true },
  },
  {
    id: 'hype',
    name: 'The hype person',
    line: 'Reacts to every message within a minute.',
    accent: '#ff4d8d',
    skin: TONES[4],
    hair: 'highpony',
    hc: '#1a1614',
    mood: 'grin',
    outfit: 'tee',
    shirt: '#fff',
    prop: 'phone',
    f: { lashes: true, earrings: true },
    m: { hair: 'flattop' },
  },
  {
    id: 'nightowl',
    name: 'The night owl',
    line: 'Does their best work at 3 AM.',
    accent: '#4b55d6',
    skin: TONES[0],
    hc: '#3a2a20',
    mood: 'tired',
    outfit: 'hoodie',
    shirt: '#4b55d6',
    wear: ['hood'],
    prop: 'mug',
    extra: ['bags'],
    f: { lashes: true },
    m: { extra: ['bags', 'stubble'] },
  },
  {
    id: 'earlybird',
    name: 'The early bird',
    line: 'Finished their task before you woke up.',
    accent: '#ffb020',
    skin: TONES[3],
    hair: 'afro',
    hc: '#1f1a17',
    mood: 'grin',
    outfit: 'shirt',
    shirt: '#ececec',
    prop: 'coffee',
    f: { lashes: true, earrings: true },
    m: { beard: true },
  },
  {
    id: 'finisher',
    name: 'The finisher',
    line: 'Takes the tasks nobody wanted, and finishes them.',
    accent: '#3fa35b',
    skin: TONES[1],
    hair: 'flattop',
    hc: '#2a211c',
    mood: 'calm',
    outfit: 'tee',
    shirt: '#9c9c9c',
    prop: 'checklist',
    f: { hair: 'bun', lashes: true },
    m: {},
  },
  {
    id: 'newbie',
    name: 'The new one',
    line: 'First project, and read the whole split twice.',
    accent: '#e4572e',
    skin: TONES[2],
    hair: 'tuft',
    hc: '#7a4a2a',
    mood: 'nervous',
    outfit: 'tee',
    shirt: '#fff',
    prop: 'ticket',
    extra: ['sweat'],
    f: { hair: 'highpony', lashes: true },
    m: {},
  },
];
// Which avatar each person picked, the skin tone they chose, and the version: f or m (would be new).
// Theo hasn't picked one yet, so Troupe's logo stands in for him.
const AV = (() => {
  const INK = '#151515',
    SW = 2.6;
  const ln = (w = SW) =>
    `stroke="${INK}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"`;
  const P = (d, f = 'none', w = SW) => `<path d="${d}" fill="${f}" ${w ? ln(w) : ''}/>`;
  const O = (x, y, r, f = 'none', w = SW) =>
    `<circle cx="${x}" cy="${y}" r="${r}" fill="${f}" ${w ? ln(w) : ''}/>`;
  const E = (x, y, rx, ry, f = 'none', w = SW) =>
    `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${f}" ${w ? ln(w) : ''}/>`;
  const B = (x, y, w, h, r, f = 'none', sw = SW) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${f}" ${sw ? ln(sw) : ''}/>`;
  const T = (d, f, w) =>
    `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${w + SW * 2}" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="${f}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  const G = (t, s) => `<g transform="${t}">${s}</g>`;
  const K = '#2b2b2b',
    K2 = '#4a4a4a',
    GR = '#9c9c9c',
    LG = '#e6e6e6',
    W = '#fff',
    TONGUE = '#e8857f',
    MOUTH = '#6b2a2a';

  const HEAD = 'M55 60C55 43 66 33 80 33S105 43 105 60v6c0 16-11 26-25 26S55 82 55 66z';
  const TORSO = 'M24 162C24 134 38 117 64 110c3-1 6-3 7-6q9 9 18 0c1 3 4 5 7 6 26 7 40 24 40 52z';

  // Faces
  const BROWS = {
    smile: 'M63.5 53q5.5-3.5 11-1.5M85.5 51.5q5.5-2 11 1.5',
    grin: 'M63.5 51.5q5.5-4 11-2M85.5 49.5q5.5-2 11 2',
    wow: 'M63.5 48.5q5.5-4 11-2M85.5 46.5q5.5-2 11 2',
    nervous: 'M64 53.5q5-.5 10.5-4.5M85.5 49q5 4 10.5 4.5',
    focus: 'M64 50.5q6 .5 10.5 4.5M85.5 55q4.5-4 10.5-4.5',
    tired: 'M64 54h10.5M85.5 54H96',
    calm: 'M64 51q5-3 10.5-1M85.5 50q5.5-2 10.5 1',
    smug: 'M64 53.5h10.5M85.5 49q5.5-2.5 11 .5',
  };
  const MOUTHS = {
    smile: () => P('M72.5 77q7.5 6.5 15 0', 'none', 2.4),
    grin: () =>
      P('M70.5 75h19c0 7-4.2 12-9.5 12s-9.5-5-9.5-12z', W, 2.2) +
      '<path d="M74.6 83.6c2.6-2.4 8.2-2.4 10.8 0-1.6 2.3-3.4 3.4-5.4 3.4s-3.8-1.1-5.4-3.4z" fill="' +
      TONGUE +
      '"/>',
    wow: () => E(80, 80, 3.8, 4.8, MOUTH, 2.2),
    nervous: () => P('M71.5 79.5q2.1-2.4 4.2 0t4.2 0 4.2 0 4.2 0', 'none', 2.2),
    focus: () => P('M83.2 79.4q2.6 5 5 .4', TONGUE, 1.8) + P('M74.5 79.5h10', 'none', 2.4),
    tired: () => P('M74.5 80q5.5-1.8 11 0', 'none', 2.2),
    calm: () => P('M74 77.5q6 4.5 12 0', 'none', 2.4),
    smug: () => P('M73 79q8 3 14.5-3.5', 'none', 2.4),
  };
  function eyes(mood, skin, look) {
    if (mood === 'calm') return P('M64.5 63.5q5-5.5 10 0M85.5 63.5q5-5.5 10 0', 'none', 2.6);
    const big = mood === 'wow',
      rx = big ? 5.6 : 5.2,
      ry = big ? 6.8 : 6,
      pr = big ? 2.1 : 2.6;
    const [dx, dy] = look || [0.6, 0.8];
    let s =
      E(69.5, 62, rx, ry, W, 2) +
      E(90.5, 62, rx, ry, W, 2) +
      `<circle cx="${69.5 + dx}" cy="${62 + dy}" r="${pr}" fill="${INK}"/><circle cx="${90.5 + dx}" cy="${62 + dy}" r="${pr}" fill="${INK}"/>`;
    if (mood === 'tired' || mood === 'smug')
      s +=
        P('M64.2 62.2a5.3 6.1 0 0 1 10.6 0z', skin, 2) +
        P('M85.2 62.2a5.3 6.1 0 0 1 10.6 0z', skin, 2);
    return s;
  }
  const EXTRA = {
    bags: () => `<g opacity=".7">${P('M65 70.6q4.5 2 9 0M86 70.6q4.5 2 9 0', 'none', 1.6)}</g>`,
    freckles: () =>
      `<g fill="${INK}" opacity=".5">${[
        [63.5, 72.5],
        [66.5, 74.5],
        [69.5, 72.8],
        [90.5, 72.8],
        [93.5, 74.5],
        [96.5, 72.5],
      ]
        .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1"/>`)
        .join('')}</g>`,
    blush: () =>
      `<g fill="#ff7b6b" opacity=".35"><circle cx="64" cy="73.5" r="3.6"/><circle cx="96" cy="73.5" r="3.6"/></g>`,
    sweat: () =>
      P(
        'M107.5 43c-2.7 3.7-3.7 5.9-2.3 7.9 1.6 2.2 5.1 1.2 5.3-1.6.2-2-1-3.6-3-6.3z',
        '#bfe3ff',
        1.8,
      ),
    flour: () =>
      `<ellipse cx="95.5" cy="75" rx="4.8" ry="2.6" fill="#fff" stroke="#d9cfc3" stroke-width="1"/><circle cx="99.5" cy="70.5" r="1.7" fill="#fff" stroke="#d9cfc3" stroke-width="1"/>`,
    stubble: () =>
      `<g fill="${INK}" opacity=".45">${[
        [64, 80],
        [67, 84.5],
        [71, 87.5],
        [75.5, 89.4],
        [80, 90],
        [84.5, 89.4],
        [89, 87.5],
        [93, 84.5],
        [96, 80],
        [70, 82],
        [90, 82],
        [76, 85.5],
        [84, 85.5],
      ]
        .map(([x, y]) => `<circle cx="${x}" cy="${y}" r=".9"/>`)
        .join('')}</g>`,
  };
  const BEARD =
    'M55.5 64c0 18 10 29.5 24.5 29.5S104.5 82 104.5 64c-4 6-8.5 9-13 9-3.5 0-6.5-2.6-11.5-2.6s-8 2.6-11.5 2.6c-4.5 0-9-3-13-9z';
  const MOUSTACHE =
    'M70.5 75.8c3-3.6 6.3-3.8 9.5-1.6 3.2-2.2 6.5-2 9.5 1.6-3.2 1.6-6.3 1.6-9.5 0-3.2 1.6-6.3 1.6-9.5 0z';

  // Hair: back is drawn behind the head, front over it
  const scallop = (cx, cy, r, n, b) => {
    let d = '';
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2,
        x = cx + r * Math.cos(a),
        y = cy + r * Math.sin(a);
      d += i
        ? `A${b} ${b} 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)}`
        : `M${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    return d + 'z';
  };
  const HAIR = {
    messy: {
      front: (c) =>
        P(
          'M53.5 64C49 46 56 30 70 27.5l-2.5-7 9.5 5 3.5-7.5 5 7.5 9-4-1.5 8.5c10 3 15.5 14.5 12.5 34.5l-4.5-10.5-4 5.5-3-9-6 5-4-8.5-6 6.5-4.5-7.5-5.5 7-4-8-5 7.5-3-5z',
          c,
        ),
    },
    curly: {
      front: (c) =>
        [
          [57, 58, 6],
          [57.5, 47, 8],
          [64.5, 37.5, 9],
          [76.5, 31.5, 9.5],
          [88.5, 32, 9.5],
          [99, 38.5, 9],
          [103, 49.5, 8],
          [103, 59.5, 6],
          [67, 45, 5.5],
          [78, 42.5, 6],
          [90, 43.5, 5.5],
        ]
          .map(([x, y, r]) => O(x, y, r, c))
          .join(''),
    },
    slick: {
      front: (c) =>
        P(
          'M54 60C51 42 62 29 80 29s29 11 26 29c-5-10-14-16-28-16-6 0-10-1-12-4-4 6-8 13-12 22z',
          c,
        ) + P('M66 38c1-4 4-7 8-8.5', 'none', 1.8),
    },
    short: {
      front: (c) =>
        P('M54 61c-2-19 9-32 26-32s28 13 26 32c-3-6-6-10-11-12-9 3-21 3-30 0-5 2-8 6-11 12z', c),
    },
    buzz: { front: (c) => P('M56 54c2-13 11-21 24-21s22 8 24 21c-7-4-15-6-24-6s-17 2-24 6z', c) },
    bun: {
      back: (c) => O(80, 24, 10.5, c),
      front: (c) => P('M55 58c-1-16 10-26 25-26s26 10 25 26c-5-8-14-12-25-12s-20 4-25 12z', c),
    },
    bob: {
      back: (c) =>
        P('M50 62c-2-22 11-35 30-35s32 13 30 35l1 24c-5 3-11 3-16 1H65c-5 2-11 2-16-1z', c),
      front: (c) =>
        P(
          'M55 58c0-16 10-27 25-27s25 11 25 27c-4-1-6-4-7-9-6 4-12 5-18 5s-13-1-18-5c-1 5-3 8-7 9z',
          c,
        ),
    },
    pony: {
      back: (c) => P('M100 40c11 4 16 18 12 32-2 7-6 12-10 14 2-8 1-15-3-20z', c),
      front: (c) => P('M54 60c-2-18 9-31 26-31s29 12 26 30c-9-10-22-14-37-12-6 3-11 8-15 13z', c),
    },
    long: {
      back: (c) => P('M50 60c-2-21 11-33 30-33s32 12 30 33l2 52H48z', c),
      front: (c) =>
        P('M55 64c-3-21 7-35 25-35s28 14 25 35c-4-10-10-19-20-23l-5-2-5 2c-10 4-16 13-20 23z', c),
    },
    highpony: {
      back: (c) => P('M82 30c4-10 15-14 22-9s6 15 2 22c-1-7-6-11-12-12z', c),
      front: (c) => P('M54 61c-2-19 10-32 26-32s28 13 26 32c-6-9-15-14-26-14s-20 5-26 14z', c),
    },
    afro: {
      back: (c) => P(scallop(80, 48, 31, 16, 7), c),
      front: (c) => P('M56 56c2-14 11-22 24-22s22 8 24 22c-6-4-14-6-24-6s-18 2-24 6z', c),
    },
    flattop: {
      front: (c) =>
        P(
          'M55 59c0-10 0-20 1-26 .5-3 2.5-5 5.5-5h37c3 0 5 2 5.5 5 1 6 1 16 1 26-5-6.5-13-9.5-25-9.5s-20 3-25 9.5z',
          c,
        ),
    },
    swoop: {
      front: (c) => P('M54 62c-3-20 9-33 26-33 16 0 28 12 26 31-6-6-12-8-18-8-10 0-18 6-34 10z', c),
    },
    tuft: {
      front: (c) =>
        P('M54 61c-2-19 9-32 26-32s28 13 26 32c-3-6-6-10-11-12-9 3-21 3-30 0-5 2-8 6-11 12z', c) +
        P('M78 30.5c-3.5-6-1.5-11.5 5-12.5-2 4-1.2 7.5 2.2 10.5', c),
    },
    none: {},
  };
  // Hats and other things worn on the head, drawn over the hair
  const HAT = {
    cap: (a) =>
      P('M55.5 50c0-14 10.5-22 24.5-22s24.5 8 24.5 22z', a) +
      P('M80 28.5v21', 'none', 1.8) +
      O(80, 28.5, 2.4, a, 1.8) +
      P('M50.5 50.5c8-3.5 51-3.5 59 0 1.5 3-1 6-5 6-13-2.5-36-2.5-49 0-4 0-6.5-3-5-6z', a),
    beanie: (a) =>
      P('M53.5 49c0-16 12-27 26.5-27s26.5 11 26.5 27z', a) +
      B(51, 42.5, 58, 11, 5, a) +
      `<g opacity=".55">${P('M59 45v6M65 45v6M71 45v6M77 45v6M83 45v6M89 45v6M95 45v6M101 45v6', 'none', 1.4)}</g>`,
    bandana: (a) =>
      P('M54 50.5c0-14 12-23.5 26-23.5s26 9.5 26 23.5c-8-2.5-17-3.5-26-3.5s-18 1-26 3.5z', a) +
      `<g fill="#fff">${[
        [63, 41],
        [72, 36],
        [82, 34.5],
        [92, 37],
        [99, 43],
        [70, 44],
        [87, 42.5],
      ]
        .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.7"/>`)
        .join('')}</g>` +
      P('M104 46l11-5-2.5 9.5z', a) +
      P('M104.5 49.5l9.5 6.5-10.5 1z', a),
    chef: () =>
      O(65, 22, 11, W) +
      O(95, 22, 11, W) +
      O(80, 15.5, 12.5, W) +
      B(57.5, 24.5, 45, 15, 3, W) +
      P('M63 31.5h34', 'none', 1.4),
    beret: (a) =>
      P(
        'M49.5 42c1-11 17-17.5 34-15.5 14 1 25.5 7 24.5 14-1 5.5-13.5 6.5-29.5 6.5-15 0-29.5 1-29-5z',
        a,
      ) + P('M84 26.6l1.4-5', 'none', 2.6),
    phones: (a) =>
      T('M54 62C51 37 64 24 80 24s29 13 26 38', K, 4) +
      B(45.5, 53, 12.5, 23, 5, a) +
      B(102, 53, 12.5, 23, 5, a),
    headset: () =>
      T('M55 60C52 38 64 26 80 26s28 12 25 34', K, 3) +
      B(101.5, 55, 9, 18, 4, K) +
      P('M106 72c-3 8-9 11-17 11.5', 'none', 2.4) +
      O(88, 83.5, 2.6, K, 1.6),
    glasses: () =>
      O(69.5, 62, 7.6, 'rgba(255,255,255,.25)', 2.2) +
      O(90.5, 62, 7.6, 'rgba(255,255,255,.25)', 2.2) +
      P('M77.1 61.5q2.9-2 5.8 0M61.9 60.3l-6.4-1.6M98.1 60.3l6.4-1.6', 'none', 2.2),
    squares: () =>
      B(61.5, 55.8, 16, 12.5, 4, 'rgba(255,255,255,.25)', 2.2) +
      B(82.5, 55.8, 16, 12.5, 4, 'rgba(255,255,255,.25)', 2.2) +
      P('M77.5 61q2.5-1.6 5 0M61.5 60l-6-1.4M98.5 60l6-1.4', 'none', 2.2),
    pencil: (a) =>
      G(
        'rotate(-62 104 52)',
        B(88, 49, 26, 6.5, 1.5, a, 2) +
          P('M114 49l7 3.25-7 3.25z', '#f3d9b1', 2) +
          '<circle cx="120" cy="52.25" r="1.2" fill="' +
          INK +
          '"/>' +
          B(84, 49, 4.5, 6.5, 1.5, '#ef8fa0', 2),
      ),
    stylus: (a) => T('M64 11L95 31', a, 3.2),
  };

  // Outfits. under: behind the neck. body: the torso and its details.
  const OUTFIT = {
    tee: (c) => P(TORSO, c) + P('M67 106.5q13 12.5 26 0', 'none', 2),
    hoodie: (c) =>
      P(TORSO, c) +
      P('M74 109v15M86 109v15', 'none', 2) +
      B(72.5, 123, 3, 5.5, 1.5, W, 1.6) +
      B(84.5, 123, 3, 5.5, 1.5, W, 1.6) +
      P('M54 163v-11q0-5 5-5h42q5 0 5 5v11', 'none', 2),
    hoodieUnder: (c) => P('M59 113c-6-8-4-21 7-25 9-3 19-3 28 0 11 4 13 17 7 25', c),
    shirt: (c) =>
      P(TORSO, c) +
      P('M71 103l-9 10.5 15.5 1.5zM89 103l9 10.5-15.5 1.5z', c) +
      P('M80 114v48', 'none', 2) +
      `<circle cx="80" cy="126" r="1.7" fill="${INK}"/><circle cx="80" cy="142" r="1.7" fill="${INK}"/>`,
    turtle: (c) => P(TORSO, c) + B(68.5, 91, 23, 18, 7, c) + P('M70.5 98.5h19', 'none', 1.6),
    blazer: (c, a, inner = W) =>
      P(TORSO, c) +
      P('M70 104q10 9 20 0l-10 30z', inner) +
      P('M70 104l-6 10 5 4-2 4 13 12M90 104l6 10-5 4 2 4-13 12', 'none', 2) +
      `<circle cx="80" cy="146" r="2" fill="${INK}"/>`,
    apron: (c, a, inner = W) =>
      P(TORSO, c) +
      P('M67 106.5q13 12.5 26 0', 'none', 2) +
      P('M62 121h36v42H62z', inner) +
      P('M64 121l6.5-15.5M96 121l-6.5-15.5', 'none', 2.2) +
      P('M70 137h20v10H70z', 'none', 2),
    jacket: (c) =>
      P(TORSO, c) + P('M80 109v53', 'none', 2) + P('M69 103l-3.5 7.5q14.5 7.5 29 0L91 103', c),
  };

  // Things they hold. pose: how the arms go. L and R: where the hands are.
  const PROP = {
    timeline: {
      pose: 'hold',
      L: [47, 145],
      R: [113, 145],
      draw: (a) =>
        B(46, 108, 68, 44, 5, '#d4d4d4') +
        B(51.5, 113.5, 57, 33, 2, '#2f2f2f', 0) +
        B(55, 118, 22, 6, 2, a, 0) +
        B(79, 118, 13, 6, 2, '#8a8a8a', 0) +
        B(55, 127, 12, 6, 2, '#8a8a8a', 0) +
        B(69, 127, 28, 6, 2, a, 0) +
        B(55, 136, 30, 6, 2, '#8a8a8a', 0) +
        B(87, 136, 14, 6, 2, a, 0) +
        `<path d="M84 114.5v31" stroke="#fff" stroke-width="1.8"/>` +
        P('M38 152h84l-6 9H44z', LG),
    },
    code: {
      pose: 'hold',
      L: [47, 139],
      R: [113, 139],
      draw: (a) =>
        B(46, 102, 68, 44, 5, '#d4d4d4') +
        B(51.5, 107.5, 57, 33, 2, '#2f2f2f', 0) +
        `<path d="M70 116l-8 7.5 8 7.5M90 116l8 7.5-8 7.5M84 112.5l-8 22" fill="none" stroke="${a}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>` +
        P('M38 146h84l-6 9H44z', LG),
    },
    page: {
      pose: 'hold',
      L: [55, 134],
      R: [105, 134],
      draw: () =>
        B(54, 101, 52, 62, 3, W) +
        `<g opacity=".8">${P('M61 112h38M61 121h30M61 130h38M61 139h22M61 148h34', 'none', 1.6)}</g>` +
        P('M59 121l4-3 4 3 4-3 4 3 4-3 4 3 4-3 4 3', 'none', 1.8),
    },
    camcorder: {
      pose: 'hold',
      L: [51, 128],
      R: [101, 130],
      draw: (a) =>
        B(82, 97, 18, 11, 3, K) +
        B(50, 105, 52, 36, 7, K) +
        O(68, 123, 14, K2) +
        O(68, 123, 8.5, '#1d1d1d', 2) +
        O(65, 120, 2.4, '#fff', 0) +
        `<circle cx="93" cy="113" r="3" fill="${a}"/>`,
    },
    mic: {
      pose: 'raise',
      R: [117, 111],
      draw: () =>
        G('rotate(14 113 100)', B(109, 90, 8, 26, 3, K) + B(107.5, 88, 11, 6, 2, GR, 2)) +
        O(110.5, 80, 9, '#bdbdbd') +
        `<g opacity=".6">${P('M103 77h15M102.5 82h16M106 72.5v15M111 71v18M116 72.5v15', 'none', 1.2)}</g>`,
    },
    thumb: {
      pose: 'hold',
      L: [43, 128],
      R: [117, 128],
      draw: (a) =>
        B(42, 100, 76, 52, 5, W) +
        O(66, 126, 12, '#f6d2b8', 2.2) +
        `<circle cx="62" cy="123" r="1.6" fill="${INK}"/><circle cx="70" cy="123" r="1.6" fill="${INK}"/>` +
        E(66, 131, 2.4, 3, MOUTH, 1.6) +
        O(66, 126, 17.5, 'none', 0).replace(
          'fill="none"',
          `fill="none" stroke="${a}" stroke-width="3"`,
        ) +
        `<path d="M108 108l-17 13M91 121l9 .5M91 121l3.6-8.4" fill="none" stroke="${a}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`,
    },
    boom: {
      pose: 'none',
      bg: () =>
        T('M-8 2L30 17', '#6f6f6f', 3.4) +
        G(
          'rotate(10 48 20)',
          B(26, 10, 46, 20, 10, '#a3a3a3') +
            `<g opacity=".45">${P('M33 12v-3.5M40 11v-4M47 11v-4M54 11v-4M61 11v-4M67 12v-3.5M33 28v3.5M40 29v4M47 29v4M54 29v4M61 29v4M67 28v3.5', 'none', 1.4)}</g>`,
        ),
    },
    tablet: {
      pose: 'hold',
      L: [47, 134],
      R: [113, 134],
      draw: (a) =>
        B(46, 104, 68, 46, 6, K) +
        B(51.5, 109.5, 57, 35, 3, W, 1.6) +
        P('M58 137q8-28 16-16t14 0 12 14', 'none', 1.2).replace(INK, '#bbb') +
        [
          [60, 137, 0.25],
          [70, 123, 0.45],
          [80, 118, 0.65],
          [90, 124, 0.85],
          [99, 137, 1],
        ]
          .map(
            ([x, y, o]) =>
              `<circle cx="${x}" cy="${y}" r="4.6" fill="${a}" opacity="${o}" stroke="${INK}" stroke-width="1.6"/>`,
          )
          .join(''),
    },
    swatches: {
      pose: 'raise',
      R: [116, 113],
      draw: (a) =>
        ['#ff6f61', '#f2c14e', '#46b5e8', a]
          .map((f, i) =>
            G(
              `rotate(${-54 + i * 18} 116 113)`,
              B(110.5, 68, 11, 46, 3, W, 2) +
                B(110.5, 68, 11, 21, 3, f, 2) +
                P('M113.5 95h5', 'none', 1.4),
            ),
          )
          .join('') + O(116, 107, 2.2, W, 1.6),
    },
    clipboard: {
      pose: 'hold',
      L: [53, 140],
      R: [107, 140],
      draw: (a) =>
        B(52, 102, 56, 60, 4, '#9c9c9c') +
        B(57, 111, 46, 52, 2, W, 2) +
        B(69, 97, 22, 10, 3, K2, 2) +
        [120, 131, 142, 153]
          .map(
            (y, i) =>
              B(62, y - 3.5, 7, 7, 1.5, W, 1.6) +
              P(`M73 ${y}h${i % 2 ? 18 : 24}`, 'none', 1.6) +
              (i < 2
                ? `<path d="M62.5 ${y}l2.5 3 5.5-7" fill="none" stroke="${a}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`
                : ''),
          )
          .join(''),
    },
    pot: {
      pose: 'hold',
      L: [44, 126],
      R: [116, 126],
      draw: () =>
        `<g opacity=".6">${P('M68 108c-3-4 3-6 0-10s3-6 0-10M80 106c-3-4 3-6 0-10s3-6 0-10M92 108c-3-4 3-6 0-10s3-6 0-10', 'none', 1.6)}</g>` +
        T('M90 120L104 88', '#c8925a', 4) +
        E(105.5, 84, 4.5, 6.5, '#c8925a', 2.2) +
        P('M50 120h60v24c0 9-7 15-15 15H65c-8 0-15-6-15-15z', K) +
        B(44, 114, 72, 9, 4.5, K2) +
        B(38, 120, 10, 8, 3, K2, 2) +
        B(112, 120, 10, 8, 3, K2, 2),
    },
    loaf: {
      pose: 'hold',
      L: [53, 138],
      R: [107, 138],
      draw: (a) =>
        P('M48 131c0-15 14-22 32-22s32 7 32 22c0 8-6 12-14 12H62c-8 0-14-4-14-12z', a) +
        P('M65 115.5l5 8M77 112.5l5 9M89 114.5l5 8', 'none', 2),
    },
    guitar: {
      pose: 'guitar',
      draw: (a) =>
        G(
          'translate(60 142) rotate(45)',
          B(-3.6, -72, 7.2, 52, 2, '#7a5537', 2.2) +
            B(-6.5, -86, 13, 16, 3, K, 2.2) +
            P(
              'M0-24c9.5 0 14.5 6.5 14.5 13.5 0 5-3 8-3 10 0 3 9.5 6.5 9.5 15.5 0 11.5-9.5 19.5-21 19.5S-21 26.5-21 15c0-9 9.5-12.5 9.5-15.5 0-2-3-5-3-10C-14.5-17.5-9.5-24 0-24z',
              a,
            ) +
            O(0, 5, 6.5, K, 2.2) +
            B(-7, 20, 14, 4.5, 2, K, 1.6) +
            `<path d="M-1.6-70V22M1.6-70V22" stroke="#e6e6e6" stroke-width=".9"/>`,
        ),
      L: [55, 146],
      R: [97, 104],
    },
    sketch: {
      pose: 'hold',
      L: [47, 136],
      R: [100, 124],
      draw: () =>
        B(46, 106, 66, 50, 3, W) +
        [54, 62, 70, 78, 86, 94, 102].map((x) => O(x, 106, 2.4, W, 1.6)).join('') +
        P('M62 138c2-10 8-16 14-16 5 0 7 4 4 8-4 5 2 10 8 4', 'none', 1.8) +
        P('M84 120l3 3 4-6', 'none', 1.8),
      fore: (a) => T('M104 116L92 132', a, 4) + P('M90.5 134.5l1.7-4 2.6 2z', '#f3d9b1', 1.4),
    },
    papers: {
      pose: 'hold',
      L: [51, 136],
      R: [109, 136],
      draw: (a) =>
        B(60, 96, 13, 13, 1.5, a, 2) +
        B(54, 108, 56, 50, 2, W, 2) +
        B(50, 104, 56, 50, 2, W) +
        `<g opacity=".75">${P('M57 114h36M57 122h42M57 130h30M57 138h40M57 146h26', 'none', 1.5)}</g>` +
        B(99, 118, 13, 13, 1.5, a, 2) +
        B(80, 146, 13, 13, 1.5, a, 2),
    },
    phone: {
      pose: 'raise',
      R: [116, 113],
      draw: () =>
        B(106, 80, 21, 36, 5, K) +
        B(109, 84, 15, 26, 2, W, 0) +
        P(
          'M116.5 101.5s-5-3.2-5-6.5c0-3 3.6-3.8 5-1.3 1.4-2.5 5-1.7 5 1.3 0 3.3-5 6.5-5 6.5z',
          '#ff5c8a',
          0,
        ),
      fore: (a) =>
        [
          [132, 64, 1],
          [124, 46, 0.8],
          [140, 82, 0.7],
        ]
          .map(([x, y, s]) =>
            G(
              `translate(${x} ${y}) scale(${s})`,
              P(
                'M0 7s-9-5.8-9-11.8c0-5.4 6.5-6.9 9-2.4 2.5-4.5 9-3 9 2.4 0 6-9 11.8-9 11.8z',
                a,
                2.2,
              ),
            ),
          )
          .join(''),
    },
    mug: {
      pose: 'hold',
      L: [67, 133],
      R: [93, 133],
      bg: () =>
        P('M130 14a13 13 0 1 0 12 18 10.5 10.5 0 1 1-12-18z', '#f4efe0', 2.2) +
        `<g fill="${INK}"><circle cx="114" cy="22" r="1.3"/><circle cx="146" cy="50" r="1.1"/><circle cx="20" cy="34" r="1.2"/></g>`,
      draw: () =>
        `<g opacity=".6">${P('M74 108c-3-4 3-6 0-10M84 106c-3-4 3-6 0-10', 'none', 1.6)}</g>` +
        P('M93 121c8 0 8 14 0 14', 'none', 3) +
        B(64, 112, 30, 34, 5, W) +
        P('M70 124h18', 'none', 1.6),
    },
    coffee: {
      pose: 'raise',
      R: [116, 111],
      bg: (a) =>
        O(34, 31, 10, a, 2.4) +
        P(
          'M34 16v-5M34 46v5M19 31h-5M49 31h5M23.4 20.4l-3.5-3.5M44.6 41.6l3.5 3.5M23.4 41.6l-3.5 3.5M44.6 20.4l3.5-3.5',
          'none',
          2.4,
        ),
      draw: () =>
        P('M106 85h20l-3 31h-14z', W) +
        P('M107.6 97h16.8l-.9 10h-15z', '#c8925a', 2) +
        B(104, 80, 24, 6, 3, K, 2.2),
    },
    checklist: {
      pose: 'hold',
      L: [57, 122],
      R: [103, 122],
      draw: (a) =>
        B(55, 99, 50, 70, 2, W) +
        B(53, 95, 54, 8, 4, LG, 2.2) +
        [112, 124, 136, 148, 160]
          .map(
            (y) =>
              `<path d="M61 ${y}l3 3 6-7" fill="none" stroke="${a}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>` +
              P(`M75 ${y}h22`, 'none', 1.6),
          )
          .join(''),
    },
    ticket: {
      pose: 'hold',
      L: [45, 130],
      R: [115, 130],
      draw: (a) =>
        P('M44 112h72v11a6.5 6.5 0 0 0 0 13v11H44v-11a6.5 6.5 0 0 0 0-13z', a) +
        `<path d="M93 115v29" stroke="#fff" stroke-width="2" stroke-dasharray="3 3"/><path d="M54 123h28M54 131h18" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/>` +
        G(
          'translate(97.5 122) scale(.55)',
          `<g fill="#fff"><circle cx="6" cy="11" r="2.4"/><circle cx="12" cy="8" r="2.4"/><circle cx="18" cy="11" r="2.4"/></g><path d="M5 16.5c3.8 3 10.2 3 14 0" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/>`,
        ),
    },
    none: { pose: 'none' },
  };

  const hand = (x, y, skin) =>
    E(x, y, 7.2, 8.4, skin, 2.2) + P(`M${x - 3.5} ${y - 2}h5M${x - 3.5} ${y + 2.4}h5`, 'none', 1.4);
  function arms(p, sleeve, skin) {
    if (p.pose === 'hold') {
      const [lx, ly] = p.L,
        [rx, ry] = p.R;
      return {
        tubes:
          T(`M36 172C37 152 ${lx - 9} ${ly + 13} ${lx} ${ly}`, sleeve, 17) +
          T(`M124 172C123 152 ${rx + 9} ${ry + 13} ${rx} ${ry}`, sleeve, 17),
        hands: hand(lx, ly, skin) + hand(rx, ry, skin),
      };
    }
    if (p.pose === 'raise') {
      const [rx, ry] = p.R;
      return {
        tubes: T(`M126 174C132 150 ${rx + 8} ${ry + 18} ${rx} ${ry}`, sleeve, 16),
        hands: hand(rx, ry, skin),
      };
    }
    if (p.pose === 'guitar') {
      const [lx, ly] = p.L,
        [rx, ry] = p.R;
      return {
        tubes:
          T(`M30 174C32 160 ${lx - 10} ${ly + 8} ${lx} ${ly}`, sleeve, 17) +
          T(`M126 172C126 140 ${rx + 14} ${ry + 14} ${rx} ${ry}`, sleeve, 16),
        hands: hand(lx, ly, skin) + hand(rx, ry, skin),
      };
    }
    return { tubes: '', hands: '' };
  }

  // One character, as SVG content in a 160 by 160 box
  function draw(c, tone) {
    const skin = tone || c.skin,
      acc = c.accent,
      hc = c.hc || K,
      hair = HAIR[c.hair] || {},
      prop = PROP[c.prop] || PROP.none;
    const fit = OUTFIT[c.outfit] || OUTFIT.tee,
      sleeve = c.sleeve || c.shirt,
      a = arms(prop, sleeve, skin);
    const hijab = c.wear && c.wear.includes('hijab'),
      hood = c.wear && c.wear.includes('hood');
    let s = '';
    if (prop.bg) s += prop.bg(acc);
    if (hair.back && !hijab) s += hair.back(hc);
    if (c.wear && c.wear.includes('stylus')) s += HAT.stylus(acc);
    if (c.outfit === 'hoodie' && !hood) s += OUTFIT.hoodieUnder(c.shirt);
    if (c.wear && c.wear.includes('neckphones')) s += T('M60 105c0-12 40-12 40 0', K, 3.5);
    if (!hijab) s += P('M71 82v24h18V82', skin);
    s += fit(c.shirt, acc, c.inner);
    if (c.wear && c.wear.includes('neckphones'))
      s += B(53.5, 97, 15, 18, 6.5, acc) + B(91.5, 97, 15, 18, 6.5, acc);
    if (hijab)
      s += P(
        'M46 68C46 41 61 27 80 27s34 14 34 41c0 15 6 27 16 37-14 12-32 17-50 17s-36-5-50-17c10-10 16-22 16-37z',
        c.scarf,
      );
    if (hood) s += P('M47 72c-1-28 13-45 33-45s34 17 33 45c0 14-4 25-9 32H56c-5-7-9-18-9-32z', acc);
    if (!hijab && !hood && !['long', 'bob'].includes(c.hair))
      s +=
        O(55.5, 66, 5.5, skin, 2.4) +
        O(104.5, 66, 5.5, skin, 2.4) +
        P('M53.5 63.5q-2.2 2.5 0 5M106.5 63.5q2.2 2.5 0 5', 'none', 1.6);
    s += P(HEAD, skin);
    if (c.beard) s += P(BEARD, hc) + P('M72 77.2q8-3.4 16 0-2 6-8 6t-8-6z', skin, 0);
    for (const x of c.extra || []) if (x !== 'sweat') s += EXTRA[x]();
    s += eyes(c.mood, skin, c.look);
    if (c.lashes)
      s += P(
        c.mood === 'calm'
          ? 'M64.6 63.3l-3-1.9M95.4 63.3l3-1.9'
          : 'M64.9 58.3l-3.2-2.7M95.1 58.3l3.2-2.7',
        'none',
        2,
      );
    if (!(c.wear || []).some((w) => ['cap', 'beanie', 'bandana'].includes(w)))
      s += P(BROWS[c.mood] || BROWS.smile, 'none', 2.8);
    s += P('M80.5 64c2.2 3.5 2.8 6.5-.8 8', 'none', 2.2);
    if (c.moustache) s += P(MOUSTACHE, hc, 2);
    s += (MOUTHS[c.mood] || MOUTHS.smile)();
    if (hood)
      s +=
        P('M60 51c4-8 12-12 20-12s16 4 20 12c-6-3-13-4-20-4s-14 1-20 4z', hc) +
        T('M57 88C49 62 58 37 80 37s31 25 23 51', acc, 4);
    else if (!hijab && hair.front) s += hair.front(hc);
    if (c.earrings && !hijab && !hood)
      s += O(55, 74.5, 2.4, '#f2c14e', 1.6) + O(105, 74.5, 2.4, '#f2c14e', 1.6);
    if (hijab) s += T('M57.5 80C53 52 63 34 80 34s27 18 22.5 46', c.scarf, 5);
    for (const w of c.wear || []) if (HAT[w] && w !== 'stylus') s += HAT[w](c.hat || acc);
    if ((c.extra || []).includes('sweat')) s += EXTRA.sweat();
    s +=
      a.tubes +
      (prop.draw ? prop.draw(acc, skin) : '') +
      a.hands +
      (prop.fore ? prop.fore(acc) : '');
    return s;
  }

  // The logo: three dots over a smile, as the default avatar
  const LOGO_ART =
    O(46, 72, 14.5, '#f2c14e') +
    O(80, 52, 14.5, '#e4572e') +
    O(114, 72, 14.5, '#79aee8') +
    `<path d="M38 104c22 19 62 19 84 0" fill="none" stroke="${INK}" stroke-width="10" stroke-linecap="round"/>`;

  return { draw, LOGO_ART, INK };
})();
// A colour mixed with white: p of the colour, the rest white
const AVS = Object.fromEntries(AVATARS.map((a) => [a.id, a]));
const tint = (hex, p) => {
  const n = parseInt(hex.slice(1), 16),
    f = (c) => Math.round(c * p + 255 * (1 - p));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
};
const ART_CACHE = {};
export function artSVG(id, tone, crop = 'head', v = 'f') {
  const k = `${id}|${tone}|${crop}|${v}`;
  if (ART_CACHE[k]) return ART_CACHE[k];
  const a = AVS[id] || AVS.troupe,
    logo = a.id === 'troupe';
  const box =
    crop === 'card'
      ? logo
        ? [14, 4, 132, 152]
        : [14, 8, 132, 152]
      : logo
        ? [14, 14, 132, 132]
        : [41, 20, 78, 78];
  const bg = logo ? '#fff' : tint(a.accent, crop === 'card' ? 0.16 : 0.26);
  return (ART_CACHE[k] =
    `<svg viewBox="${box.join(' ')}" aria-hidden="true" focusable="false"><rect x="${box[0]}" y="${box[1]}" width="${box[2]}" height="${box[3]}" fill="${bg}"/>${logo ? AV.LOGO_ART : AV.draw(a[v] ? Object.assign({}, a, a[v]) : a, TONES[tone] || a.skin)}</svg>`);
}
export { AVATARS, TONES };
