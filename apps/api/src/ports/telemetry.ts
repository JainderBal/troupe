/**
 * What a span or a measurement carries: never personal data, secrets or free text (#59). Route
 * patterns, queue and tool names, status codes and Troupe's own error codes are fine; a raw path,
 * a query, a name or an email is not.
 */
export type TelemetryAttributes = Readonly<Record<string, string | number | boolean>>;

/** OpenTelemetry's span kinds: a request served, a call made, a job run. */
export type SpanKind = 'internal' | 'server' | 'client' | 'producer' | 'consumer';

export interface SpanOptions {
  readonly kind?: SpanKind;
  readonly attributes?: TelemetryAttributes;
  /**
   * The W3C `traceparent` of the work this span continues, such as the request whose event a job
   * delivers. Without it, the span continues the current one, if any.
   */
  readonly parent?: string | null;
}

/** The span a callback runs in. */
export interface Span {
  /** Renames it, for a name known only later, such as a request's route once it is routed. */
  rename(name: string): void;
  setAttributes(attributes: TelemetryAttributes): void;
  /** Marks it failed, with a short code such as `internal_error` or a status. */
  fail(code: string): void;
}

/**
 * Every metric Troupe records (#59), its kind and unit. Counters and histograms are recorded as
 * things happen; gauges are set by the `ops.watch` job from the system's status every 5 minutes.
 */
export const METRICS = {
  'http.server.request.duration': {
    kind: 'histogram',
    unit: 's',
    description: 'How long requests took, by method, route and status.',
  },
  'troupe.jobs.runs': {
    kind: 'counter',
    unit: '{attempt}',
    description: 'Job attempts, by queue and outcome: completed, retried or failed.',
  },
  'troupe.jobs.duration': {
    kind: 'histogram',
    unit: 's',
    description: 'How long job attempts took, by queue.',
  },
  'troupe.mcp.tool.calls': {
    kind: 'counter',
    unit: '{call}',
    description: "Calls from members' Claude Code, by tool and outcome: ok, refused or failed.",
  },
  'troupe.outbox.pending': {
    kind: 'gauge',
    unit: '{event}',
    description: 'Events committed but not yet handed to their consumers.',
  },
  'troupe.outbox.lag': {
    kind: 'gauge',
    unit: 's',
    description: 'How long the oldest event not yet relayed has waited.',
  },
  'troupe.jobs.failed': {
    kind: 'gauge',
    unit: '{job}',
    description: 'Jobs that failed for good in the last 24 hours, by queue.',
  },
  'troupe.webhooks.pending': {
    kind: 'gauge',
    unit: '{event}',
    description: "Stripe's events received and not yet processed.",
  },
  'troupe.webhooks.lag': {
    kind: 'gauge',
    unit: 's',
    description: "How long the oldest of Stripe's events not yet processed has waited.",
  },
  'troupe.webhooks.failed': {
    kind: 'gauge',
    unit: '{event}',
    description: "Stripe's events whose handlers failed, until they are replayed.",
  },
  'troupe.transfers.held': {
    kind: 'gauge',
    unit: '{transfer}',
    description: "Transfers held because their member's payout account can't receive money yet.",
  },
  'troupe.transfers.held.age': {
    kind: 'gauge',
    unit: 's',
    description: 'How long the oldest held transfer has been held.',
  },
  'troupe.transfers.failed': {
    kind: 'gauge',
    unit: '{transfer}',
    description: 'Transfers Stripe refused, until they are sent again.',
  },
  'troupe.payouts.awaiting_approval': {
    kind: 'gauge',
    unit: '{payout}',
    description: 'Payout statements waiting for every member to approve them.',
  },
  'troupe.payouts.awaiting_approval.age': {
    kind: 'gauge',
    unit: 's',
    description: 'How long the oldest payout statement has waited for approval.',
  },
  'troupe.pledges.payment_failed': {
    kind: 'gauge',
    unit: '{pledge}',
    description: 'Pledges whose charge failed, waiting for their backer to pay.',
  },
  'troupe.refunds.waiting': {
    kind: 'gauge',
    unit: '{cost}',
    description: "Shared costs giving their members' money back.",
  },
  'troupe.costs.unfunded_near_deadline': {
    kind: 'gauge',
    unit: '{cost}',
    description: 'Shared costs not fully paid with two days or less to their deadline.',
  },
  'troupe.settle_ups.overdue': {
    kind: 'gauge',
    unit: '{settle_up}',
    description: 'Settle-ups declared more than a week ago and not yet paid in.',
  },
  'troupe.emails.failed': {
    kind: 'gauge',
    unit: '{email}',
    description: 'Emails that failed to send in the last 24 hours.',
  },
  'troupe.emails.suppressed': {
    kind: 'gauge',
    unit: '{address}',
    description: 'Addresses suppressed in the last 24 hours because they bounced or complained.',
  },
} as const;

export type MetricName = keyof typeof METRICS;
type MetricsOf<Kind extends string> = {
  [Name in MetricName]: (typeof METRICS)[Name]['kind'] extends Kind ? Name : never;
}[MetricName];
export type CounterName = MetricsOf<'counter'>;
export type HistogramName = MetricsOf<'histogram'>;
export type GaugeName = MetricsOf<'gauge'>;

/**
 * Traces and metrics (#59), exported over OTLP when an endpoint is configured. Without one every
 * call does nothing and nothing is sent anywhere.
 */
export interface Telemetry {
  /**
   * Runs `run` in a new span, ended when it settles. A rejection gives the span an `error.type`
   * (the domain error's code, or the error's name) and fails it, unless it is a domain error: a
   * refusal is an answer, not a failure. Error messages and stacks are never recorded.
   */
  span<T>(name: string, options: SpanOptions, run: (span: Span) => Promise<T>): Promise<T>;
  /** The current span as a W3C `traceparent`, to carry across the outbox or a job; or null. */
  traceParent(): string | null;
  /** The current trace's id, for log lines and error reports; null when nothing is traced. */
  traceId(): string | null;
  count(metric: CounterName, value: number, attributes?: TelemetryAttributes): void;
  record(metric: HistogramName, value: number, attributes?: TelemetryAttributes): void;
  gauge(metric: GaugeName, value: number, attributes?: TelemetryAttributes): void;
}

const NO_SPAN: Span = {
  rename: () => undefined,
  setAttributes: () => undefined,
  fail: () => undefined,
};

/** Telemetry when no exporter is configured: spans only run their callbacks. */
export const NO_TELEMETRY: Telemetry = {
  span: (_name, _options, run) => run(NO_SPAN),
  traceParent: () => null,
  traceId: () => null,
  count: () => undefined,
  record: () => undefined,
  gauge: () => undefined,
};
