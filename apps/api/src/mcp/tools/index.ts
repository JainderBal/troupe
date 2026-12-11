import { TOOL_NAME } from '../../domain/agent-calls.js';
import type { AgentTool, McpServices } from '../registry.js';
import { accountTools } from './account.js';
import { applicationTools } from './applications.js';
import { briefTools } from './briefs.js';
import { campaignTools } from './campaigns.js';
import { chatTools } from './chat.js';
import { costTools } from './costs.js';
import { kitTools } from './kits.js';
import { moneyTools } from './money.js';
import { noteTools } from './notes.js';
import { offerTools } from './offers.js';
import { settleUpTools } from './settle-ups.js';
import { projectTools } from './projects.js';
import { proposalTools } from './proposals.js';
import { reviewTools } from './reviews.js';
import { roleTools } from './roles.js';
import { submissionTools } from './submissions.js';
import { taskTools } from './tasks.js';
import { waitingTools } from './waiting.js';

/** Every tool the MCP endpoint offers, in the order agents see them. */
export function agentTools(services: McpServices): readonly AgentTool[] {
  const tools = [
    ...accountTools(services),
    ...waitingTools(services),
    ...projectTools(services),
    ...roleTools(services),
    ...applicationTools(services),
    ...kitTools(services),
    ...campaignTools(services),
    ...costTools(services),
    ...moneyTools(services),
    ...offerTools(services),
    ...settleUpTools(services),
    ...briefTools(services),
    ...taskTools(services),
    ...submissionTools(services),
    ...reviewTools(services),
    ...noteTools(services),
    ...chatTools(services),
    ...proposalTools(services),
  ];
  const names = new Set<string>();
  for (const { name } of tools) {
    if (!TOOL_NAME.test(name)) throw new Error(`MCP tool name "${name}" is not snake_case.`);
    if (names.has(name)) throw new Error(`Two MCP tools are called "${name}".`);
    names.add(name);
  }
  return tools;
}
