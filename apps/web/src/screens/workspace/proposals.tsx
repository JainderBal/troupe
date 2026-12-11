import type { components } from '@troupe/client';
import { useState } from 'react';
import { unwrap } from '../../api/errors';
import { useMembers, useTaskProposals } from '../../api/project';
import { useApiMutation } from '../../api/queries';
import { shortDate } from '../../ui/format';
import { Prose } from '../../ui/prose';
import { sayError } from '../../ui/say';

type Proposal = components['schemas']['TaskProposal'];

/**
 * The tasks proposed in the group chat, by people (`/task`, or "Make a task from this") or by
 * someone's Claude Code. A person puts each on the board, choosing who does it and by when, or
 * turns it down. Claude Code only ever proposes.
 */
export function ProposedTasks(props: { readonly projectId: string }) {
  const proposals = useTaskProposals(props.projectId);
  const items = proposals.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <div className="props ws-props">
      <div className="props-h">
        {items.length === 1 ? '1 proposed task' : `${items.length} proposed tasks`}
        <span>from the chat. Anyone in the project decides which go on the board.</span>
      </div>
      {items.map(({ proposal, duplicates }) => (
        <ProposalRow
          key={proposal.id}
          projectId={props.projectId}
          proposal={proposal}
          duplicate={duplicates[0]?.ref}
        />
      ))}
    </div>
  );
}

function ProposalRow(props: {
  readonly projectId: string;
  readonly proposal: Proposal;
  readonly duplicate: string | undefined;
}) {
  const { projectId, proposal } = props;
  const members = useMembers(projectId);
  const [assigneeId, setAssigneeId] = useState(proposal.suggestedAssigneeId ?? '');
  const [dueDate, setDueDate] = useState(proposal.dueDate ?? '');
  const refresh = [['project', projectId]] as const;
  const params = { params: { path: { projectId, proposalId: proposal.id } } };
  const accept = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/task-proposals/{proposalId}/accept', {
          ...params,
          body: { assigneeId: assigneeId || null, ...(dueDate ? { dueDate } : {}) },
        }),
      ),
    refresh,
  );
  const reject = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/task-proposals/{proposalId}/reject', {
          ...params,
          body: {},
        }),
      ),
    refresh,
  );
  const busy = accept.isPending || reject.isPending;
  const failed = accept.error ?? reject.error;
  const suggested = members.data?.items.find((m) => m.userId === proposal.suggestedAssigneeId);
  const proposer = members.data?.items.find((m) => m.userId === proposal.proposedBy);
  const by = proposer
    ? proposal.via === 'claude_code'
      ? `${proposer.displayName}’s Claude Code`
      : proposer.displayName
    : 'Someone';
  return (
    <div className="prop ws-prop">
      <div className="prop-t">
        {proposal.title}
        <small>
          {`${by} proposed it`}
          {suggested ? ` for ${suggested.displayName}` : ''}
          {proposal.dueDate ? `, due ${shortDate(proposal.dueDate)}` : ''}
          {props.duplicate ? `. Looks like ${props.duplicate}, already on the board.` : ''}
        </small>
        {proposal.description && <Prose className="ws-prop-d" text={proposal.description} />}
      </div>
      <div className="ws-prop-pick">
        <select
          className="inp"
          aria-label="Who does it"
          value={assigneeId}
          onChange={(e) => setAssigneeId(e.target.value)}
        >
          <option value="">Nobody yet</option>
          {members.data?.items.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.displayName}
            </option>
          ))}
        </select>
        <input
          className="inp"
          type="date"
          aria-label="Due"
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value)}
        />
        <span className="acts">
          <button
            className="btn xs"
            type="button"
            disabled={busy}
            onClick={() => accept.mutate(undefined)}
          >
            Accept
          </button>
          <button
            className="btn xs ghost"
            type="button"
            disabled={busy}
            onClick={() => reject.mutate(undefined)}
          >
            Reject
          </button>
        </span>
      </div>
      {failed && <p className="help ws-err">{sayError(failed)}</p>}
    </div>
  );
}

/** What a new proposal starts from: what was typed after `/task`, or the message picked. */
export interface TaskSeed {
  readonly title: string;
  readonly description?: string;
  readonly sourceMessageIds?: readonly string[];
}

/** A message, as a task title: its first line, without markdown marks, at most 200 characters. */
export function titleFrom(body: string): string {
  const line = body.split('\n').find((l) => l.trim()) ?? '';
  const plain = line
    .replace(/^\s*(#{1,3}|[-*]|\d+[.)])\s+/, '')
    .replace(/\*\*|`/g, '')
    .trim();
  return plain.length > 200 ? `${plain.slice(0, 197)}…` : plain;
}

/**
 * Proposing a task from the group chat: its title, who should do it and by when. It waits in the
 * chat for someone to accept it onto the board, maybe changed, or reject it.
 */
export function ProposeTaskCard(props: {
  readonly projectId: string;
  readonly seed: TaskSeed;
  readonly done: () => void;
}) {
  const { projectId, seed } = props;
  const members = useMembers(projectId);
  // `@handle` in what was typed picks who, and leaves the title.
  const handle = /(^|\s)@([a-z0-9_.]+)/i.exec(seed.title)?.[2]?.toLowerCase();
  const named = members.data?.items.find((m) => m.handle?.toLowerCase() === handle);
  // `/task @omar cut it` reads "Cut it", for Omar.
  const [title, setTitle] = useState(() => {
    const rest = handle ? seed.title.replace(/(^|\s)@[a-z0-9_.]+\s*/i, '$1').trim() : seed.title;
    return rest.charAt(0).toUpperCase() + rest.slice(1);
  });
  const [assigneeId, setAssigneeId] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState('');
  const who = assigneeId ?? named?.userId ?? '';
  const propose = useApiMutation(
    (client) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/task-proposals', {
          params: { path: { projectId } },
          body: {
            proposals: [
              {
                title: title.trim(),
                ...(seed.description ? { description: seed.description } : {}),
                suggestedAssigneeId: who || null,
                dueDate: dueDate || null,
                sourceMessageIds: [...(seed.sourceMessageIds ?? [])],
              },
            ],
          },
        }),
      ),
    [['project', projectId, 'task-proposals']],
  );
  return (
    <form
      className="ws-propose"
      aria-label="Propose a task"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) propose.mutate(undefined, { onSuccess: props.done });
      }}
    >
      <div className="ws-propose-h">
        <b>Propose a task</b>
        <span>It waits in the chat until someone puts it on the board.</span>
      </div>
      <input
        className="inp"
        aria-label="What needs doing"
        placeholder="What needs doing"
        maxLength={200}
        value={title}
        autoFocus
        onChange={(e) => setTitle(e.target.value)}
      />
      <div className="ws-prop-pick">
        <label className="ws-propose-f">
          <span>Who does it?</span>
          <select className="inp" value={who} onChange={(e) => setAssigneeId(e.target.value)}>
            <option value="">Not sure yet</option>
            {members.data?.items.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.displayName}
              </option>
            ))}
          </select>
        </label>
        <label className="ws-propose-f">
          <span>By when?</span>
          <input
            className="inp"
            type="date"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
          />
        </label>
        <span className="grow" />
        <button className="btn xs ghost" type="button" onClick={props.done}>
          Cancel
        </button>
        <button
          className="btn xs accent"
          type="submit"
          disabled={!title.trim() || propose.isPending}
        >
          Propose
        </button>
      </div>
      {propose.isError && <p className="help ws-err">{sayError(propose.error)}</p>}
    </form>
  );
}
