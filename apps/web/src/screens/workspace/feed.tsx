import { type ReactNode, useEffect, useRef, useState } from 'react';
import { unwrap } from '../../api/errors';
import { useMessages } from '../../api/project';
import { useApiMutation } from '../../api/queries';
import { Avatar } from '../../ui/avatar';
import { when } from '../../ui/format';
import { Icon } from '../../ui/icon';
import { Prose } from '../../ui/prose';
import { sayError } from '../../ui/say';
import { ProposeTaskCard, type TaskSeed, titleFrom } from './proposals';

/** A channel's messages, oldest first, with a composer. Posts by someone's Claude Code say so. */
export function Feed(props: {
  readonly projectId: string;
  readonly channelId: string | undefined;
  readonly placeholder: string;
  readonly empty: string;
  /** Shown after the messages, above the composer: the group chat's proposed tasks. */
  readonly after?: ReactNode;
  /** The group chat: `/task`, and "Make a task from this" on each message, propose tasks. */
  readonly proposeTasks?: boolean;
}) {
  const { projectId, channelId } = props;
  const messages = useMessages(projectId, channelId);
  const [text, setText] = useState('');
  const [seed, setSeed] = useState<TaskSeed | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const post = useApiMutation(
    (client, body: string) =>
      unwrap(
        client.POST('/api/v1/projects/{projectId}/channels/{channelId}/messages', {
          params: { path: { projectId, channelId: channelId ?? '' } },
          body: { body },
        }),
      ),
    [['project', projectId, 'messages', channelId]],
  );
  const items = [...(messages.data?.items ?? [])]
    .filter((m) => !m.deletedAt)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [items.length, seed]);

  const command = props.proposeTasks ? /^\/task\b\s*/i.exec(text) : null;
  const send = () => {
    const body = text.trim();
    if (!body || !channelId) return;
    if (command) {
      setSeed({ title: text.slice(command[0].length).trim() });
      setText('');
      return;
    }
    post.mutate(body, { onSuccess: () => setText('') });
  };

  return (
    <>
      <div className="feed">
        <div className="feed-in">
          {items.map((m, i) => {
            const prev = items[i - 1];
            const cc = m.via === 'claude_code';
            if (m.via === 'system') {
              return (
                <div className="sys" key={m.id}>
                  <div>
                    {m.body}
                    <time>{when(m.createdAt)}</time>
                  </div>
                </div>
              );
            }
            const author = m.author ?? { userId: m.id, displayName: 'Someone' };
            const cont = prev && prev.via === m.via && prev.author?.userId === author.userId;
            return (
              <div className={`msg${cc ? ' cc' : ''}${cont ? ' cont' : ''}`} key={m.id}>
                <span className="msg-av">
                  <Avatar id={author.userId} />
                </span>
                <div className="msg-b">
                  <div className="msg-h">
                    <b>{author.displayName}</b>
                    {cc && <span className="via">via Claude Code</span>}
                    <time>{when(m.createdAt)}</time>
                  </div>
                  <Prose className="msg-t ws-msg" text={m.body ?? ''} />
                </div>
                {props.proposeTasks && m.body && (
                  <button
                    className="ibtn ws-maketask"
                    type="button"
                    title="Make a task from this"
                    aria-label="Make a task from this"
                    onClick={() =>
                      setSeed({
                        title: titleFrom(m.body ?? ''),
                        description: m.body ?? undefined,
                        sourceMessageIds: [m.id],
                      })
                    }
                  >
                    <Icon name="list-checks" />
                  </button>
                )}
              </div>
            );
          })}
          {messages.isSuccess && items.length === 0 && <div className="empty">{props.empty}</div>}
          {props.after}
          {seed && (
            <ProposeTaskCard
              key={JSON.stringify(seed)}
              projectId={projectId}
              seed={seed}
              done={() => setSeed(null)}
            />
          )}
          <div ref={end} />
        </div>
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          rows={1}
          placeholder={props.placeholder}
          aria-label={props.placeholder}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        {props.proposeTasks && text.startsWith('/') && (
          <div className="ws-slash" role="note">
            {command ? (
              <>
                <b>/task</b> Press Enter to propose “{text.slice(command[0].length).trim() || '…'}”
                as a task. You’ll pick who and when.
              </>
            ) : (
              <>
                <b>/task</b> what needs doing, like <code>/task @jay cut the trailer</code>
              </>
            )}
          </div>
        )}
        <div className="comp-row">
          {post.isError && (
            <span className="help ws-err">
              Didn’t send. {sayError(post.error)} Your message is still here.{' '}
              <button className="linkish" type="button" onClick={send}>
                Try again
              </button>
            </span>
          )}
          <span className="grow" />
          <button
            className="send"
            type="submit"
            disabled={!text.trim() || post.isPending}
            aria-label={command ? 'Propose a task' : 'Send'}
          >
            <Icon name="arrow-up" />
          </button>
        </div>
      </form>
    </>
  );
}
