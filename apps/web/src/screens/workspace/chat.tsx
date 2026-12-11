import { useChannel } from '../../api/project';
import { Feed } from './feed';
import { useWorkspace } from './frame';
import { ProposedTasks } from './proposals';

/** The project's group chat. */
export function ChatView() {
  const { project } = useWorkspace();
  const channel = useChannel(project.id);
  return (
    <div className="view on" data-view="chat">
      <header className="vhead">
        <div className="grow">
          <h1>Group chat</h1>
        </div>
      </header>
      <Feed
        projectId={project.id}
        channelId={channel.data?.id}
        placeholder="Message the group, or /task to propose one"
        empty="No messages yet. Say hello to the team."
        after={<ProposedTasks projectId={project.id} />}
        proposeTasks
      />
    </div>
  );
}
