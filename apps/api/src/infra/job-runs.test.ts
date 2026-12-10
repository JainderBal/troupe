import { describe, expect, it } from 'vitest';
import { type QueueSpec, UnrecoverableJobError } from '../ports/jobs.js';
import { RecordingErrorReporter } from '../testing/error-reporter.js';
import { MemoryLogger } from '../testing/memory-logger.js';
import { createRecordingTelemetry } from '../testing/telemetry.js';
import { observeAttempt, splitTraceParent, TRACE_PARENT_KEY } from './job-runs.js';

const spec: QueueSpec = {
  name: 'email.send',
  attempts: 2,
  retryDelaySeconds: 30,
  timeoutSeconds: 60,
};

function observers() {
  const recording = createRecordingTelemetry();
  return {
    ...recording,
    logger: new MemoryLogger(),
    errors: new RecordingErrorReporter(),
  };
}

describe('splitTraceParent', () => {
  it('takes the trace out of a stored payload, and leaves any other payload alone', () => {
    expect(splitTraceParent({ emailId: 'e-1', [TRACE_PARENT_KEY]: '00-a-b-01' })).toEqual({
      payload: { emailId: 'e-1' },
      traceParent: '00-a-b-01',
    });
    expect(splitTraceParent({ emailId: 'e-1', [TRACE_PARENT_KEY]: 7 })).toEqual({
      payload: { emailId: 'e-1' },
      traceParent: null,
    });
    expect(splitTraceParent({ emailId: 'e-1' })).toEqual({
      payload: { emailId: 'e-1' },
      traceParent: null,
    });
    expect(splitTraceParent(null)).toEqual({ payload: null, traceParent: null });
  });
});

describe('observeAttempt', () => {
  it('runs a job in a span that continues the trace that enqueued it, then counts it', async () => {
    const o = observers();
    const traceParent = await o.telemetry.span('POST /invitations', {}, () =>
      Promise.resolve(o.telemetry.traceParent()),
    );

    await observeAttempt(o, spec, { id: 'job-1', name: spec.name, attempt: 1 }, traceParent, () =>
      Promise.resolve(),
    );

    const [request, job] = o.spans();
    expect(job?.name).toBe('job email.send');
    expect(job?.attributes).toEqual({ 'troupe.job.queue': 'email.send', 'troupe.job.attempt': 1 });
    expect(job?.spanContext().traceId).toBe(request?.spanContext().traceId);
    expect(await o.metrics()).toEqual(
      expect.arrayContaining([
        {
          name: 'troupe.jobs.runs',
          attributes: { queue: 'email.send', outcome: 'completed' },
          value: 1,
        },
        { name: 'troupe.jobs.duration', attributes: { queue: 'email.send' }, value: 1 },
      ]),
    );
  });

  it('reports a job only once it has failed for good', async () => {
    const o = observers();
    const fail = () => Promise.reject(new Error('Resend is down'));

    await expect(
      observeAttempt(o, spec, { id: 'job-1', name: spec.name, attempt: 1 }, null, fail),
    ).rejects.toThrow('Resend is down');
    expect(o.errors.reports).toEqual([]);
    expect(o.logger.find('job attempt failed; it will be retried')).toBeDefined();

    await expect(
      observeAttempt(o, spec, { id: 'job-1', name: spec.name, attempt: 2 }, null, fail),
    ).rejects.toThrow('Resend is down');
    await expect(
      observeAttempt(o, spec, { id: 'job-2', name: spec.name, attempt: 1 }, null, () =>
        Promise.reject(new UnrecoverableJobError('No such email.')),
      ),
    ).rejects.toThrow('No such email.');

    expect(o.errors.reports.map((report) => report.context)).toEqual([
      { source: 'job', where: 'email.send', id: 'job-1' },
      { source: 'job', where: 'email.send', id: 'job-2' },
    ]);
    expect(await o.metrics()).toEqual(
      expect.arrayContaining([
        {
          name: 'troupe.jobs.runs',
          attributes: { queue: 'email.send', outcome: 'retried' },
          value: 1,
        },
        {
          name: 'troupe.jobs.runs',
          attributes: { queue: 'email.send', outcome: 'failed' },
          value: 2,
        },
      ]),
    );
  });
});
