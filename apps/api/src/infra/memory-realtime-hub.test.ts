import { describe, expect, it } from 'vitest';
import { MemoryLogger } from '../testing/memory-logger.js';
import { MemoryRealtimeHub } from './memory-realtime-hub.js';

describe('MemoryRealtimeHub', () => {
  it('tells every subscriber the streams, each once, until it unsubscribes', async () => {
    const hub = new MemoryRealtimeHub(new MemoryLogger());
    const [first, second] = [[] as string[][], [] as string[][]];
    const unsubscribe = hub.subscribe((streams) => first.push([...streams]));
    hub.subscribe((streams) => second.push([...streams]));

    await hub.publish(['project:a', 'user:b', 'project:a']);
    await hub.publish([]);
    unsubscribe();
    await hub.publish(['user:c']);

    expect(first).toEqual([['project:a', 'user:b']]);
    expect(second).toEqual([['project:a', 'user:b'], ['user:c']]);
  });

  it('hears a function subscribed twice twice, and stops each on its own', async () => {
    const hub = new MemoryRealtimeHub(new MemoryLogger());
    const heard: string[] = [];
    const listener = (streams: readonly string[]) => heard.push(...streams);
    const unsubscribe = hub.subscribe(listener);
    hub.subscribe(listener);

    await hub.publish(['user:a']);
    unsubscribe();
    unsubscribe();
    await hub.publish(['user:b']);
    expect(heard).toEqual(['user:a', 'user:a', 'user:b']);
  });

  it('logs a listener that throws, and the others still hear', async () => {
    const logger = new MemoryLogger();
    const hub = new MemoryRealtimeHub(logger);
    const heard: string[] = [];
    hub.subscribe(() => {
      throw new Error('broken listener');
    });
    hub.subscribe((streams) => heard.push(...streams));

    await hub.publish(['project:a']);
    expect(heard).toEqual(['project:a']);
    expect(logger.find('realtime listener failed')).toMatchObject({
      level: 'error',
      fields: { err: 'broken listener' },
    });
  });
});
