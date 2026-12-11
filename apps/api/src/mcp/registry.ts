import type { z } from 'zod';
import type { SessionEffect } from '../services/agent-activity.js';
import type { AgentCaller, AgentCallService } from '../services/agent-calls.js';
import type { AgentTokenService } from '../services/agent-tokens.js';
import type { AgentReviewService } from '../services/agent-reviews.js';
import type { AgentWorkService } from '../services/agent-work.js';
import type { ApplicantNoteService } from '../services/applicant-notes.js';
import type { ApplicationService } from '../services/applications.js';
import type { AssetService } from '../services/assets.js';
import type { BriefService } from '../services/briefs.js';
import type { CampaignService } from '../services/campaigns.js';
import type { ChatService } from '../services/chat.js';
import type { CheckService } from '../services/checks.js';
import type { CostService } from '../services/costs.js';
import type { KitService } from '../services/kits.js';
import type { MoneyService } from '../services/money.js';
import type { OfferService } from '../services/offers.js';
import type { SettleUpService } from '../services/settle-ups.js';
import type { NoteService } from '../services/notes.js';
import type { NotificationService } from '../services/notifications.js';
import type { ProfileService } from '../services/profiles.js';
import type { ProjectContextService } from '../services/project-context.js';
import type { ProjectService } from '../services/projects.js';
import type { RoleService } from '../services/roles.js';
import type { SubmissionService } from '../services/submissions.js';
import type { TaskProposalService } from '../services/task-proposals.js';
import type { TaskService } from '../services/tasks.js';

/** The services tools call: all of Troupe an agent can reach. */
export interface McpServices {
  readonly agentCalls: AgentCallService;
  readonly agentReviews: AgentReviewService;
  readonly agentTokens: AgentTokenService;
  readonly agentWork: AgentWorkService;
  readonly applicantNotes: ApplicantNoteService;
  readonly applications: ApplicationService;
  readonly assets: AssetService;
  readonly briefs: BriefService;
  readonly campaigns: CampaignService;
  readonly chat: ChatService;
  readonly checks: CheckService;
  /** Shared costs (#45): read, proposed and reminded of, never approved or paid. */
  readonly costs: CostService;
  readonly kits: KitService;
  /** The money page (#41): read only. */
  readonly money: MoneyService;
  readonly notes: NoteService;
  /** What waits for the person (#188): read only, and it marks nothing read. */
  readonly notifications: NotificationService;
  /** What a project sells from its page (#38, #144): read only. */
  readonly offers: OfferService;
  /** What receivers of settled-up sources declared (#100): read only. */
  readonly settleUps: SettleUpService;
  readonly profiles: ProfileService;
  readonly projectContext: ProjectContextService;
  readonly projects: ProjectService;
  readonly roles: RoleService;
  readonly submissions: SubmissionService;
  readonly taskProposals: TaskProposalService;
  readonly tasks: TaskService;
}

/**
 * One tool a creator's Claude Code may call (#27). Like an HTTP route, a tool checks the shape of
 * its input with zod and calls services, which decide what may be done and by whom; it holds no
 * rules of its own. The registry records every call, refused or failed ones included.
 */
export interface AgentTool<
  Input extends z.ZodObject = z.ZodObject,
  Output extends object = object,
> {
  /** snake_case and stable: agents, and people's Claude Code settings, refer to it. */
  readonly name: string;
  readonly title: string;
  /** What the tool does and when to use it, written for an agent choosing among tools. */
  readonly description: string;
  /** Strict, so an argument the tool does not know is refused rather than ignored. */
  readonly input: Input;
  /** The tool changes nothing in Troupe. */
  readonly readOnly: boolean;
  /** Runs the call for its person; its output is plain JSON, people's text wrapped. */
  run(caller: AgentCaller, input: z.output<Input>): Promise<Output>;
  /**
   * The project a call that worked acted in, for its record, when its arguments need not name
   * it: a task found by its reference.
   */
  projectOf?(output: Output): string | null;
  /**
   * The task a call that worked was about (#30): its call counts towards its person's session on
   * that task, which teammates see.
   */
  taskOf?(output: Output): string | null;
  /** Whether a call that worked starts the person's session on its task, or finishes it (#30). */
  readonly session?: SessionEffect;
}

/**
 * Declares a tool, typing `run`'s input from its schema, and `projectOf` and `taskOf` from its
 * output.
 */
export function defineTool<Input extends z.ZodObject, Output extends object>(
  tool: AgentTool<Input, Output>,
): AgentTool<Input, Output> {
  return tool;
}
