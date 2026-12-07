import { describe, expect, it, vi } from 'vitest';
import { UnrecoverableJobError } from '../ports/jobs.js';
import type { BriefService } from '../services/briefs.js';
import { stubJobServices } from '../testing/jobs.js';
import { sweepBriefsJob, writeBriefJob } from './briefs.js';

const PROJECT = '00000000-0000-7000-8000-0000000000aa';
const BRIEF = '00000000-0000-7000-8000-0000000000bb';
const ADA = '00000000-0000-7000-8000-00000000000a';

function context(name: string) {
  return { id: 'j1', name, attempt: 1, signal: new AbortController().signal };
}

describe('sweepBriefsJob', () => {
  it('runs every quarter of an hour and sweeps through the brief service', async () => {
    const sweep = vi.fn(() => Promise.resolve(2));
    const briefs = { sweep } as unknown as BriefService;
    expect(sweepBriefsJob.cron).toBe('*/15 * * * *');
    await sweepBriefsJob.handle({}, context(sweepBriefsJob.name), stubJobServices({ briefs }));
    expect(sweep).toHaveBeenCalledOnce();
  });
});

describe('writeBriefJob', () => {
  it("writes the daily brief, or the one asked for, with the job's signal", async () => {
    const write = vi.fn(() => Promise.resolve(null));
    const services = stubJobServices({ briefs: { write } as unknown as BriefService });
    const job = context(writeBriefJob.name);
    const daily = { kind: 'daily', projectId: PROJECT, day: '2026-02-09' };
    const asked = { kind: 'on_demand', projectId: PROJECT, briefId: BRIEF, requestedBy: ADA };
    await writeBriefJob.handle(daily, job, services);
    await writeBriefJob.handle(asked, job, services);
    expect(write.mock.calls).toEqual([
      [daily, job.signal],
      [asked, job.signal],
    ]);
  });

  it.each([
    { kind: 'daily', projectId: PROJECT },
    { kind: 'daily', projectId: PROJECT, day: '9 February' },
    { kind: 'on_demand', projectId: PROJECT, briefId: BRIEF },
    { kind: 'weekly', projectId: PROJECT, day: '2026-02-09' },
  ])('fails a malformed payload for good: %o', async (payload) => {
    const write = vi.fn();
    const services = stubJobServices({ briefs: { write } as unknown as BriefService });
    await expect(
      writeBriefJob.handle(payload, context(writeBriefJob.name), services),
    ).rejects.toBeInstanceOf(UnrecoverableJobError);
    expect(write).not.toHaveBeenCalled();
  });
});
