import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * The MCP guard (#57): members' Claude Code reaches Troupe only through the tools under
 * `src/mcp`, and those reach only the service methods below. An approval, a decision about people
 * or terms, and every move of money stay with people, in the web app: no tool may reach them,
 * whatever the tool checks first.
 */

/** What only a person does, by hand (§27): no code under `src/mcp` may reach these. */
const PEOPLE_ONLY = [
  // Taking someone into a project, or changing who is in it and what they may do (#93, #13).
  'ApplicationService.accept',
  'ApplicationService.decline',
  'MembershipService.changeRole',
  'MembershipService.transferOwnership',
  'MembershipService.remove',
  'MembershipService.leave',
  // The terms the team works on (#95).
  'TermsService.propose',
  'TermsService.accept',
  'TermsService.decline',
  'TermsService.withdraw',
  // Approving work, which earns a member's share (#34).
  'ReviewService.review',
  'Approvals.approve',
  'Approvals.settle',
  // Starting and shipping a project, and ending one early (#99).
  'LifecycleService.activate',
  'LifecycleService.complete',
  'CancelRequestService.request',
  'CancelRequestService.approve',
  'CancelRequestService.decline',
  // Shared costs (#42): proposed and reminded of by agents, never approved or paid.
  'CostService.approve',
  'CostService.decline',
  'CostService.cancel',
  'ContributionService.checkout',
  'ContributionService.fund',
  // Payouts (#40).
  'PayoutService.propose',
  'PayoutService.approve',
  'PayoutService.decline',
  'PayoutService.send',
  'PayoutService.reverse',
  'PayoutService.releaseHeld',
  // Backing, buying and settling up (#97, #38, #100).
  'CampaignService.launch',
  'CampaignService.cancel',
  'PledgeService.open',
  'PledgeService.cancel',
  'CollectionService.charge',
  'CollectionService.refund',
  'OfferService.activate',
  'OfferService.buy',
  'SettleUpService.declare',
  'SettleUpService.pay',
  'SettleUpService.cancel',
  // Where a member's money goes (#37), and the keys agents come with (#26).
  'PayoutAccountService.create',
  'PayoutAccountService.onboardingLink',
  'PayoutAccountService.dashboardLink',
  'AgentTokenService.create',
  'AgentTokenService.revoke',
] as const;

/**
 * Every service method code under `src/mcp` reaches today. A new one fails here until it is added,
 * so each is a choice someone made.
 */
const REACHED: readonly string[] = [
  // Every call is recorded, refused or not (#30).
  'AgentCallService.track',
  // Review notes from a teammate's Claude Code (#35): notes, never a decision.
  'AgentReviewService.list',
  'AgentReviewService.requests',
  'AgentReviewService.review',
  'AgentTokenService.current',
  // Working on the caller's own tasks (#28).
  'AgentWorkService.brief',
  'AgentWorkService.finish',
  'AgentWorkService.postUpdate',
  'AgentWorkService.resolve',
  'AgentWorkService.setStatus',
  'AgentWorkService.start',
  // Reading applicants, with a private note each (A1, #96): never accepting or declining them.
  'ApplicantNoteService.add',
  'ApplicantNoteService.list',
  'ApplicationService.download',
  'ApplicationService.get',
  'ApplicationService.list',
  'AssetService.complete',
  'AssetService.download',
  'AssetService.requestUpload',
  'BriefService.latest',
  'CampaignService.get',
  'ChatService.channels',
  // One message that mentioned the person, for what's waiting (#188).
  'ChatService.message',
  'ChatService.messages',
  'ChatService.post',
  'CheckService.findings',
  // Shared costs (#45): read, proposed and reminded of.
  'CostService.get',
  'CostService.list',
  'CostService.propose',
  'CostService.remind',
  // The member's own kit (#52).
  'KitService.get',
  'KitService.markReleasePosted',
  'KitService.updateMine',
  // The money page (#41), what a done project sells (#38) and what was settled up (#100): read.
  'MoneyService.summary',
  'OfferService.list',
  'SettleUpService.list',
  'NoteService.add',
  'NoteService.list',
  // What waits for the person (#188): read only, it marks nothing read.
  'NotificationService.waiting',
  'ProfileService.creator',
  'ProfileService.me',
  'ProjectContextService.context',
  'ProjectService.list',
  'RoleService.list',
  // Handing in work (#33), which people review.
  'SubmissionService.deliver',
  'SubmissionService.get',
  'SubmissionService.list',
  // Tasks proposed from chat (#29), which people accept or reject.
  'TaskProposalService.propose',
  'TaskService.get',
  'TaskService.listMine',
];

const apiRoot = fileURLToPath(new URL('../../', import.meta.url));

function sourcesIn(dir: string): string[] {
  return readdirSync(join(apiRoot, dir), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .map((file) => join(apiRoot, dir, file));
}

function program(): ts.Program {
  const configPath = join(apiRoot, 'tsconfig.json');
  const { config } = ts.readConfigFile(configPath, (path) => ts.sys.readFile(path)) as {
    config: unknown;
  };
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, apiRoot);
  return ts.createProgram({
    rootNames: [...sourcesIn('src/mcp'), ...sourcesIn('src/services')],
    options: { ...options, noEmit: true },
  });
}

const inDir = (file: ts.SourceFile, dir: string) =>
  relative(apiRoot, file.fileName).split(sep).join('/').startsWith(`${dir}/`);

/** `Class.method` for a method of a service class, or null for anything else. */
function serviceMethod(symbol: ts.Symbol | undefined): string | null {
  for (const declaration of symbol?.declarations ?? []) {
    const owner = declaration.parent;
    if (
      ts.isMethodDeclaration(declaration) &&
      ts.isClassDeclaration(owner) &&
      owner.name !== undefined &&
      inDir(declaration.getSourceFile(), 'src/services')
    ) {
      return `${owner.name.text}.${declaration.name.getText()}`;
    }
  }
  return null;
}

/** Each service method reached from `src/mcp`, by a call, a reference or destructuring. */
function reachedFromMcp(built: ts.Program): Map<string, string[]> {
  const checker = built.getTypeChecker();
  const reached = new Map<string, string[]>();
  const note = (method: string | null, node: ts.Node) => {
    if (method === null) return;
    const file = node.getSourceFile();
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    const where = `${relative(apiRoot, file.fileName)}:${line + 1}`;
    reached.set(method, [...(reached.get(method) ?? []), where]);
  };
  for (const file of built.getSourceFiles()) {
    if (!inDir(file, 'src/mcp') || file.fileName.endsWith('.test.ts')) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node)) {
        note(serviceMethod(checker.getSymbolAtLocation(node.name)), node);
      } else if (ts.isElementAccessExpression(node)) {
        note(serviceMethod(checker.getSymbolAtLocation(node.argumentExpression)), node);
      } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const name = node.propertyName ?? node.name;
        if (ts.isIdentifier(name)) {
          const holder = checker.getTypeAtLocation(node.parent);
          note(serviceMethod(holder.getProperty(name.text)), node);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return reached;
}

describe('MCP tool guard', () => {
  const built = program();
  const reached = reachedFromMcp(built);

  it('reaches exactly the service methods listed, so each new one is a choice', () => {
    expect([...reached.keys()].sort()).toEqual([...REACHED].sort());
  });

  it('never reaches an approval, a decision about people or terms, or money moving', () => {
    const offending = PEOPLE_ONLY.filter((method) => reached.has(method)).map(
      (method) => `${method} at ${reached.get(method)!.join(', ')}`,
    );
    expect(offending).toEqual([]);
  });

  it('names only methods that exist, so the list cannot go stale unnoticed', () => {
    const checker = built.getTypeChecker();
    const classes = new Map<string, ts.ClassDeclaration>();
    for (const file of built.getSourceFiles()) {
      if (!inDir(file, 'src/services')) continue;
      for (const statement of file.statements) {
        if (ts.isClassDeclaration(statement) && statement.name !== undefined) {
          classes.set(statement.name.text, statement);
        }
      }
    }
    const missing = PEOPLE_ONLY.filter((entry) => {
      const [className, method] = entry.split('.') as [string, string];
      const declaration = classes.get(className);
      if (declaration === undefined) return true;
      const instance = checker.getDeclaredTypeOfSymbol(
        checker.getSymbolAtLocation(declaration.name!)!,
      );
      return serviceMethod(instance.getProperty(method)) !== entry;
    });
    expect(missing).toEqual([]);
  });
}, 120_000);
