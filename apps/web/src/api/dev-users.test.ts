import { describe, expect, it } from 'vitest';
import { createDevUsers, CURRENT_KEY, devName, KNOWN_KEY, LAST_KEY } from './dev-users';

/** A Storage the tests can read, like the browser's. */
function memory(seed: Record<string, string> = {}) {
  const items = new Map(Object.entries(seed));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

describe('devName', () => {
  it('takes a name the way the API does', () => {
    expect(devName('maya')).toBe('maya');
    expect(devName('  @Theo.L ')).toBe('theo.l');
    expect(devName('ana_r-2')).toBe('ana_r-2');
  });

  it('refuses what the API would refuse', () => {
    for (const bad of ['', '   ', '.maya', '-maya', 'maya ines', 'maya!', 'a'.repeat(65)]) {
      expect(devName(bad)).toBeNull();
    }
    expect(devName('a'.repeat(64))).toBe('a'.repeat(64));
  });
});

describe('the development users of a tab', () => {
  it('signs a tab in, remembers the name for the browser, and tells listeners', () => {
    const tab = memory();
    const browser = memory();
    const users = createDevUsers(tab, browser);
    const heard: (string | null)[] = [];
    users.subscribe(() => heard.push(users.current()));

    users.signInAs('Maya');
    users.signInAs('theo');

    expect(users.current()).toBe('theo');
    expect(users.known()).toEqual(['theo', 'maya']);
    expect(heard).toEqual(['maya', 'theo']);
    expect(tab.items.get(CURRENT_KEY)).toBe('theo');
    expect(browser.items.get(LAST_KEY)).toBe('theo');
    expect(JSON.parse(browser.items.get(KNOWN_KEY)!)).toEqual(['theo', 'maya']);
  });

  it('keeps each tab its own person, and starts a new tab as the last one picked', () => {
    const browser = memory();
    const first = createDevUsers(memory(), browser);
    first.signInAs('maya');

    const second = createDevUsers(memory(), browser);
    expect(second.current()).toBe('maya');
    second.signInAs('theo');

    expect(first.current()).toBe('maya');
    expect(createDevUsers(memory(), browser).current()).toBe('theo');
    expect(createDevUsers(memory({ [CURRENT_KEY]: 'ana' }), browser).current()).toBe('ana');
  });

  it('puts a name picked again first, once, and keeps the 24 most recent', () => {
    const users = createDevUsers(memory(), memory());
    for (let i = 0; i < 30; i++) users.signInAs(`cook${i}`);
    users.signInAs('cook20');

    expect(users.known()).toHaveLength(24);
    expect(users.known()[0]).toBe('cook20');
    expect(users.known().filter((n) => n === 'cook20')).toHaveLength(1);
    expect(users.known()).not.toContain('cook0');
  });

  it('signs out without forgetting, and forgets without signing out', () => {
    const browser = memory();
    const users = createDevUsers(memory(), browser);
    users.signInAs('maya');
    users.signInAs('theo');

    users.signOut();
    expect(users.current()).toBeNull();
    expect(users.known()).toEqual(['theo', 'maya']);
    expect(createDevUsers(memory(), browser).current()).toBeNull();

    users.signInAs('maya');
    users.forget('theo');
    expect(users.current()).toBe('maya');
    expect(users.known()).toEqual(['maya']);
  });

  it('refuses a name the API would refuse', () => {
    const users = createDevUsers(memory(), memory());
    expect(() => users.signInAs('not a name')).toThrow(/development user/);
    expect(users.current()).toBeNull();
  });

  it('reads the list again when another tab changes it, keeping the same list when nothing did', () => {
    const browser = memory();
    const here = createDevUsers(memory(), browser);
    const there = createDevUsers(memory(), browser);
    here.signInAs('maya');
    const before = there.known();

    there.refresh();
    expect(there.known()).toEqual(['maya']);
    const after = there.known();
    there.refresh();
    expect(there.known()).toBe(after);
    expect(before).toEqual([]);
  });

  it('ignores whatever else is stored, and works with no storage at all', () => {
    const odd = memory({
      [KNOWN_KEY]: '["maya", 7, "Not OK", "maya", "theo"]',
      [CURRENT_KEY]: '!',
    });
    const users = createDevUsers(odd, odd);
    expect(users.known()).toEqual(['maya', 'theo']);
    expect(users.current()).toBeNull();
    expect(createDevUsers(memory({ [KNOWN_KEY]: '{' }), null).known()).toEqual([]);

    const none = createDevUsers(null, null);
    none.signInAs('maya');
    expect(none.current()).toBe('maya');
  });

  it('keeps working in memory when storage refuses to write', () => {
    const full = memory();
    full.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    const users = createDevUsers(full, full);
    users.signInAs('maya');
    expect(users.current()).toBe('maya');
    expect(users.known()).toEqual(['maya']);
  });
});
