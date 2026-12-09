import type { z } from 'zod';
import type { AgentCaller, AgentCallService } from '../services/agent-calls.js';
import type { AgentTokenService } from '../services/agent-tokens.js';
import type { ProfileService } from '../services/profiles.js';
import type { ProjectService } from '../services/projects.js';

/** The services tools call: all of Troupe an agent can reach. */
export interface McpServices {
  readonly agentCalls: AgentCallService;
  readonly agentTokens: AgentTokenService;
  readonly profiles: ProfileService;
  readonly projects: ProjectService;
}

/**
 * One tool a creator's Claude Code may call (#27). Like an HTTP route, a tool checks the shape of
 * its input with zod and calls services, which decide what may be done and by whom; it holds no
 * rules of its own. The registry records every call, refused or failed ones included.
 */
export interface AgentTool<Input extends z.ZodObject = z.ZodObject> {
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
  run(caller: AgentCaller, input: z.output<Input>): Promise<object>;
}

/** Declares a tool, typing `run`'s input from its schema. */
export function defineTool<Input extends z.ZodObject>(tool: AgentTool<Input>): AgentTool<Input> {
  return tool;
}
