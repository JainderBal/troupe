import {
  AGENT_IDLE_AFTER_MS,
  type AgentSession,
  type AgentSessionStatus,
  finished,
  opened,
  type SeenCall,
  sessionStatus,
  touched,
} from '../domain/agent-sessions.js';
import { type Page, pageRequest, timeCursor, timePosition, toPage } from '../domain/pagination.js';
import type { Task } from '../domain/tasks.js';
import type { Actor, User } from '../domain/users.js';
import type { Clock } from '../ports/clock.js';
import type { IdGenerator } from '../ports/ids.js';
import type { AgentSessionRepository } from '../repositories/agent-sessions.js';
import type { TaskRepository } from '../repositories/tasks.js';
import type { UnitOfWork } from '../repositories/unit-of-work.js';
import type { UserRepository } from '../repositories/users.js';
import type { Authz } from './authz.js';

export interface AgentActivityServiceDeps {
  readonly unitOfWork: UnitOfWork;
  readonly authz: Authz;
  readonly sessions: AgentSessionRepository;
  readonly tasks: TaskRepository;
  readonly users: UserRepository;
  readonly ids: IdGenerator;
  readonly clock: Clock;
}

/** What a call that worked does to its person's session on its task. */
export type SessionEffect = 'start' | 'finish';

/** A tool call, as agent activity sees it. */
export interface AgentCallSeen {
  /** Whose Claude Code made it. */
  readonly userId: string;
  readonly tool: string;
  /** When it was made. */
  readonly at: Date;
  /** The project it acted in, or named; null for one about no project. */
  readonly projectId: string | null;
  /** The task a call that worked was about, as its result shows; null for any other call. */
  readonly taskId: string | null;
  /** Set for a call that worked: `start_work` starts a session, `finish_work` finishes it. */
  readonly effect: SessionEffect | null;
}

/** A session as members see it: whose Claude Code, on which task, and how it is going. */
export interface AgentSessionView {
  readonly session: AgentSession;
  readonly status: AgentSessionStatus;
  /** Null for an account that no longer exists. */
  readonly person: User | null;
  readonly task: Task;
}

export interface AgentActivityInput {
  readonly limit?: number;
  readonly cursor?: string | null;
}

/** Opening a session races another call of the same person's at most this often. */
const OPEN_ATTEMPTS = 2;

/**
 * Agent activity (#30): whose Claude Code is working on what, for every member of a project to
 * see. Sessions come from the calls the MCP endpoint records: `start_work` opens one on its task,
 * `finish_work` finishes it, and every call in between keeps it working. Nothing a call carried
 * is kept or shown, only which tool and when.
 */
export class AgentActivityService {
  readonly #deps: AgentActivityServiceDeps;

  constructor(deps: AgentActivityServiceDeps) {
    this.#deps = deps;
  }

  /**
   * Counts a tool call towards its person's sessions, in a unit of its own. A call about a task
   * counts towards their session on it, which `start_work` opens if there is none, idle or not;
   * reading a task opens nothing. Any other call counts towards each of their sessions still
   * working in its project, or anywhere for a call about no project, as it is part of that work.
   */
  async seen(call: AgentCallSeen): Promise<void> {
    const { unitOfWork, sessions } = this.#deps;
    const counted: SeenCall = { tool: call.tool, at: call.at };
    if (call.projectId !== null && call.taskId !== null) {
      const { projectId, taskId } = call;
      await unitOfWork.run(() => this.#onTask(call, projectId, taskId, counted));
      return;
    }
    await unitOfWork.run(async () => {
      const working = await sessions.findOpenForUpdate({
        userId: call.userId,
        ...(call.projectId === null ? {} : { projectId: call.projectId }),
        seenAfter: new Date(call.at.getTime() - AGENT_IDLE_AFTER_MS),
      });
      for (const session of working) await sessions.update(touched(session, counted));
    });
  }

  async #onTask(
    call: AgentCallSeen,
    projectId: string,
    taskId: string,
    counted: SeenCall,
  ): Promise<void> {
    const { sessions, ids } = this.#deps;
    const ended = (session: AgentSession) =>
      call.effect === 'finish' ? finished(session) : session;
    for (let attempt = 0; attempt < OPEN_ATTEMPTS; attempt += 1) {
      const [open] = await sessions.findOpenForUpdate({ userId: call.userId, taskId });
      if (open !== undefined) {
        await sessions.update(ended(touched(open, counted)));
        return;
      }
      if (call.effect === null) return;
      const started = opened({ id: ids.next(), projectId, taskId, userId: call.userId }, counted);
      // False when another call of theirs opened one just now: this call counts towards that.
      if (await sessions.insert(ended(started))) return;
    }
  }

  /**
   * A page of a project's agent sessions, last seen first: whose Claude Code, on which task,
   * working, idle or finished. A session seen again while the pages are read moves to the top.
   *
   * @throws NotFound `project_not_found` for a project the actor is not in
   * @throws Validation `invalid_cursor`
   */
  async list(
    actor: Actor,
    projectId: string,
    input: AgentActivityInput = {},
  ): Promise<Page<AgentSessionView>> {
    const { authz, sessions, tasks, users, clock } = this.#deps;
    await authz.require(actor, projectId, 'workspace.read');
    const page = pageRequest(input);
    const rows = await sessions.list(projectId, {
      before: page.after === null ? null : timePosition(page.after),
      limit: page.limit,
    });
    const listed = toPage(rows, page.limit, (session) =>
      timeCursor({ createdAt: session.lastSeenAt, id: session.id }),
    );
    const userIds = [...new Set(listed.items.map(({ userId }) => userId))];
    const taskIds = [...new Set(listed.items.map(({ taskId }) => taskId))];
    const [people, onTasks] = await Promise.all([
      userIds.length === 0 ? [] : users.getMany(userIds),
      tasks.getMany(projectId, taskIds),
    ]);
    const personById = new Map(people.map((user) => [user.id, user]));
    const taskById = new Map(onTasks.map((task) => [task.id, task]));
    const now = clock.now();
    return {
      ...listed,
      // A task deleted while the page was read takes its sessions with it.
      items: listed.items.flatMap((session) => {
        const task = taskById.get(session.taskId);
        if (task === undefined) return [];
        const person = personById.get(session.userId) ?? null;
        return [{ session, status: sessionStatus(session, now), person, task }];
      }),
    };
  }
}
