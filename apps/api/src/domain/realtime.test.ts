import { describe, expect, it } from 'vitest';
import { Unauthenticated, Validation } from './errors.js';
import { parseStreamPosition, streamStart, ticketInvalid } from './realtime.js';

describe('parseStreamPosition', () => {
  it.each([
    [undefined, null],
    [null, null],
    ['', null],
    ['0', 0],
    ['42', 42],
    ['9007199254740991', Number.MAX_SAFE_INTEGER],
  ])('reads %j as %j', (value, expected) => {
    expect(parseStreamPosition(value)).toBe(expected);
  });

  it.each(['-1', '1.5', '1e3', ' 7', '0x10', 'abc', '9007199254740992', '12345678901234567'])(
    'refuses %j',
    (value) => {
      expect(() => parseStreamPosition(value)).toThrow(Validation);
      try {
        parseStreamPosition(value);
      } catch (error) {
        expect(error).toMatchObject({ code: 'invalid_last_event_id' });
      }
    },
  );
});

describe('streamStart', () => {
  it.each([
    // requested, head, first kept after it → start
    ['from now', null, 9, null, { position: 9, reset: false }],
    ['caught up already', 9, 9, null, { position: 9, reset: false }],
    ['behind, with every event kept', 4, 9, 5, { position: 4, reset: false }],
    ['from the start of a whole stream', 0, 9, 1, { position: 0, reset: false }],
    ['behind events that were deleted', 4, 9, 7, { position: 9, reset: true }],
    ['behind a stream whose kept events are all gone', 4, 9, null, { position: 9, reset: true }],
    ['ahead of the stream', 12, 9, null, { position: 9, reset: true }],
    ['ahead of a stream with nothing yet', 3, 0, null, { position: 0, reset: true }],
  ] as const)('%s', (_name, requested, head, firstAfter, expected) => {
    expect(streamStart(requested, head, firstAfter)).toEqual(expected);
  });
});

describe('ticketInvalid', () => {
  it('asks for a new ticket with a 401', () => {
    expect(ticketInvalid()).toBeInstanceOf(Unauthenticated);
    expect(ticketInvalid()).toMatchObject({ code: 'ticket_invalid' });
  });
});
