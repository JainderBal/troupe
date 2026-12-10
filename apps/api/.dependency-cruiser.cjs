/**
 * Layer rules for apps/api, enforced by `node --run arch` (part of `verify`).
 *
 *   domain → ports → repositories (interfaces) → services → http / mcp / jobs
 *   infra implements ports and repositories; only the composition root wires it in.
 *
 * Paths are relative to the directory depcruise runs in (apps/api).
 *
 * @type {import('dependency-cruiser').IConfiguration}
 */
const COMPOSITION_ROOT = '^src/(container|main|worker|stripe-replay|ops)\\.ts$';
const TESTS = '\\.test\\.ts$|^src/testing/';

module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular imports hide layering mistakes and break module initialisation.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'domain-is-pure',
      severity: 'error',
      comment:
        'domain/ imports nothing outside domain/: no other layer, no npm package, no node builtin.',
      from: { path: '^src/domain/', pathNot: TESTS },
      to: { pathNot: '^src/domain/' },
    },
    {
      name: 'ports-only-know-the-domain',
      severity: 'error',
      comment: 'Port interfaces may reference domain types only.',
      from: { path: '^src/ports/', pathNot: TESTS },
      to: { pathNot: '^src/(domain|ports)/' },
    },
    {
      name: 'repositories-are-inner',
      severity: 'error',
      comment: 'Repository interfaces and memory versions never reach outward.',
      from: { path: '^src/repositories/', pathNot: TESTS },
      to: { path: `^src/(services|http|mcp|jobs|infra|config)/|${COMPOSITION_ROOT}` },
    },
    {
      name: 'services-use-abstractions',
      severity: 'error',
      comment:
        'Services depend on domain, ports and repository interfaces only; never on infra, controllers, jobs or memory repositories.',
      from: { path: '^src/services/', pathNot: TESTS },
      to: {
        path: `^src/(http|mcp|jobs|infra|config)/|^src/repositories/memory/|${COMPOSITION_ROOT}`,
      },
    },
    {
      name: 'controllers-call-services',
      severity: 'error',
      comment: 'http/ and mcp/ call services; they never touch repositories, infra or jobs.',
      from: { path: '^src/(http|mcp)/', pathNot: TESTS },
      to: { path: `^src/(repositories|infra|jobs)/|${COMPOSITION_ROOT}` },
    },
    {
      name: 'mcp-sees-only-services',
      severity: 'error',
      comment:
        "mcp/ sees Troupe only through services and the domain (#27): an agent's tools can do no more than a service lets them.",
      from: { path: '^src/mcp/', pathNot: TESTS },
      to: { path: '^src/', pathNot: '^src/(mcp|services|domain)/' },
    },
    {
      name: 'controllers-stay-apart',
      severity: 'error',
      comment:
        'http/ mounts the MCP endpoint through an interface of its own; the composition root wires them.',
      from: { path: '^src/http/', pathNot: TESTS },
      to: { path: '^src/mcp/' },
    },
    {
      name: 'jobs-call-services',
      severity: 'error',
      comment: 'Job handlers call services; they never touch repositories, infra or controllers.',
      from: { path: '^src/jobs/', pathNot: TESTS },
      to: { path: `^src/(repositories|infra|http|mcp)/|${COMPOSITION_ROOT}` },
    },
    {
      name: 'config-is-standalone',
      severity: 'error',
      comment: 'config/ parses the environment; it may only use domain types.',
      from: { path: '^src/config/', pathNot: TESTS },
      to: { path: `^src/(ports|repositories|services|http|mcp|jobs|infra)/|${COMPOSITION_ROOT}` },
    },
    {
      name: 'infra-only-in-composition-root',
      severity: 'error',
      comment: 'Only container.ts, the entry points and tests may import infra/.',
      from: { pathNot: `^src/infra/|${COMPOSITION_ROOT}|${TESTS}` },
      to: { path: '^src/infra/' },
    },
    {
      name: 'memory-repositories-only-in-composition-root',
      severity: 'error',
      comment: 'Only container.ts and tests may pick the in-memory repositories.',
      from: { pathNot: `^src/repositories/memory/|${COMPOSITION_ROOT}|${TESTS}` },
      to: { path: '^src/repositories/memory/' },
    },
    {
      name: 'no-test-code-in-production',
      severity: 'error',
      comment: 'Production code never imports tests or test helpers.',
      from: { pathNot: TESTS },
      to: { path: TESTS },
    },
    {
      name: 'no-dev-dependencies-in-production',
      severity: 'error',
      comment: 'Production code may only use runtime dependencies (type-only imports are fine).',
      from: { path: '^src/', pathNot: TESTS },
      to: { dependencyTypes: ['npm-dev'], dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'no-unresolvable-imports',
      severity: 'error',
      comment: 'Every import must resolve.',
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '^test/fixtures/' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.ts', '.js', '.mjs', '.cjs', '.json', '.d.ts'],
    },
  },
};
