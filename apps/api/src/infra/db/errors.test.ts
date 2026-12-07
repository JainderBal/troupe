import { describe, expect, it } from 'vitest';
import { constraintOf, SQLSTATE, sqlStateOf } from './errors.js';

describe('sqlStateOf', () => {
  it('reads the code of a driver error', () => {
    expect(sqlStateOf(Object.assign(new Error('x'), { code: '23505' }))).toBe(
      SQLSTATE.uniqueViolation,
    );
  });

  it('looks through wrapping errors', () => {
    const driver = Object.assign(new Error('deadlock'), { code: '40P01' });
    const wrapped = new Error('Failed query', { cause: new Error('middle', { cause: driver }) });
    expect(sqlStateOf(wrapped)).toBe(SQLSTATE.deadlockDetected);
  });

  it('ignores codes that are not SQLSTATEs and non-errors', () => {
    expect(sqlStateOf(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBeUndefined();
    expect(sqlStateOf('40001')).toBeUndefined();
    expect(sqlStateOf(null)).toBeUndefined();
    expect(sqlStateOf({ code: 40001 })).toBeUndefined();
  });

  it('stops after a few levels', () => {
    let error: unknown = Object.assign(new Error('deep'), { code: '40001' });
    for (let i = 0; i < 6; i += 1) error = new Error('wrapper', { cause: error });
    expect(sqlStateOf(error)).toBeUndefined();
  });
});

describe('constraintOf', () => {
  it('reads the constraint a driver error names, through wrappers', () => {
    const driverError = Object.assign(new Error('duplicate key'), {
      code: '23505',
      constraint: 'project_members_ref_code_key',
    });
    expect(constraintOf(driverError)).toBe('project_members_ref_code_key');
    expect(constraintOf(new Error('query failed', { cause: driverError }))).toBe(
      'project_members_ref_code_key',
    );
    expect(constraintOf(new Error('no constraint'))).toBeUndefined();
    expect(constraintOf('text')).toBeUndefined();
  });
});
