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
 * The tasks someone's Claude Code proposed from the group chat. A person puts each on the board,
 * choosing who does it and by when, or turns it down. Claude Code only ever proposes.
 */
export function ProposedTasks(props: { readonly projectId: string }) {
  const proposals = useTaskProposals(props.projectId);
  const items = proposals.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <div className="props ws-props">
      <div className="props-h">
        {items.length === 1 ? '1 proposed task' : `${items.length} proposed tasks`}
        <span>from the chat, by Claude Code. You decide which go on the board.</span>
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
  return (
    <div className="prop ws-prop">
      <div className="prop-t">
        {proposal.title}
        <small>
          {suggested ? `Suggested for ${suggested.displayName}` : 'Nobody suggested'}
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
