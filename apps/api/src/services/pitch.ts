import { createHash, randomBytes } from 'node:crypto';
import { type Project, pitchFingerprintText } from '../domain/projects.js';
import type { NewEvent } from './events.js';

/** A new page token (#90): 128 random bits in base64url, 22 characters. */
export function newPageToken(): string {
  return randomBytes(16).toString('base64url');
}

/** A pitch's fingerprint (#90): the SHA-256 of `pitchFingerprintText`, in hex. */
export function pitchFingerprint(
  pitch: Pick<Project, 'description' | 'plan' | 'pitchVideoUrl'>,
): string {
  return createHash('sha256').update(pitchFingerprintText(pitch), 'utf8').digest('hex');
}

/**
 * The event that keeps a pitch's fingerprint in the project's history (#90): the hash, and as the
 * event's time, when it was taken. Never the plan, nor the description or link the hash covers.
 */
export function pitchRecorded(project: Project, actor: NewEvent['actor']): NewEvent {
  return {
    type: 'project.pitch_recorded',
    projectId: project.id,
    actor,
    audience: { kind: 'everyone' },
    payload: { sha256: pitchFingerprint(project) },
  };
}
