import {
  type Context,
  type Counter,
  context,
  DiagLogLevel,
  type Gauge,
  type Histogram,
  type Meter,
  ROOT_CONTEXT,
  SpanKind as OtelSpanKind,
  SpanStatusCode,
  type Span as OtelSpan,
  type Tracer,
  defaultTextMapGetter,
  defaultTextMapSetter,
  diag,
  isSpanContextValid,
  trace,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  MeterProvider,
  type MetricReader,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { BatchSpanProcessor, type SpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { isDomainError } from '../domain/errors.js';
import type { Logger } from '../ports/logger.js';
import {
  type CounterName,
  type GaugeName,
  type HistogramName,
  METRICS,
  type MetricName,
  type Span,
  type SpanKind,
  type SpanOptions,
  type Telemetry,
  type TelemetryAttributes,
} from '../ports/telemetry.js';

/** How often metrics are sent: OpenTelemetry's default. */
export const METRIC_EXPORT_INTERVAL_MS = 60_000;

/** The longest attribute value kept, such as a query's text; longer ones are cut. */
export const MAX_ATTRIBUTE_LENGTH = 2_000;

const KINDS: Readonly<Record<SpanKind, OtelSpanKind>> = {
  internal: OtelSpanKind.INTERNAL,
  server: OtelSpanKind.SERVER,
  client: OtelSpanKind.CLIENT,
  producer: OtelSpanKind.PRODUCER,
  consumer: OtelSpanKind.CONSUMER,
};

let contextManagerSet = false;

/**
 * Spans follow async code through `AsyncLocalStorage`. The context manager is global to the
 * process, so it is set once, by the first telemetry made.
 */
function ensureContextManager(): void {
  if (contextManagerSet) return;
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  contextManagerSet = true;
}

export interface OtelTelemetryOptions {
  /** `troupe-api`, `troupe-worker` or `troupe-script`. */
  readonly serviceName: string;
  /** Where finished spans go: batched to OTLP, or kept in memory by tests. */
  readonly spanProcessor: SpanProcessor;
  /** How metrics are read: exported every minute over OTLP, or collected by tests. */
  readonly metricReader: MetricReader;
}

/**
 * Traces and metrics through OpenTelemetry's SDK (#59). Spans are named for what they did (a
 * route, a queue, a tool, a query's operation), never with a raw path, a query's values or a
 * person's details.
 */
export class OtelTelemetry implements Telemetry {
  readonly #tracerProvider: TracerProvider;
  readonly #meterProvider: MeterProvider;
  readonly #tracer: Tracer;
  readonly #meter: Meter;
  readonly #propagator = new W3CTraceContextPropagator();
  readonly #counters = new Map<MetricName, Counter>();
  readonly #histograms = new Map<MetricName, Histogram>();
  readonly #gauges = new Map<MetricName, Gauge>();

  constructor(options: OtelTelemetryOptions) {
    ensureContextManager();
    const resource = resourceFromAttributes({
      'service.name': options.serviceName,
      'service.namespace': 'troupe',
    });
    this.#tracerProvider = new TracerProvider({
      resource,
      spanProcessors: [options.spanProcessor],
      spanLimits: { attributeValueLengthLimit: MAX_ATTRIBUTE_LENGTH },
    });
    this.#meterProvider = new MeterProvider({ resource, readers: [options.metricReader] });
    this.#tracer = this.#tracerProvider.getTracer('troupe');
    this.#meter = this.#meterProvider.getMeter('troupe');
  }

  span<T>(name: string, options: SpanOptions, run: (span: Span) => Promise<T>): Promise<T> {
    const parent = options.parent ? this.#contextOf(options.parent) : context.active();
    return this.#tracer.startActiveSpan(
      name,
      {
        kind: KINDS[options.kind ?? 'internal'],
        ...(options.attributes === undefined ? {} : { attributes: options.attributes }),
      },
      parent,
      async (span) => {
        try {
          return await run(wrapped(span));
        } catch (error) {
          if (isDomainError(error)) {
            span.setAttribute('error.type', error.code);
          } else {
            span.setAttribute('error.type', error instanceof Error ? error.name : 'Error');
            span.setStatus({ code: SpanStatusCode.ERROR });
          }
          throw error;
        } finally {
          span.end();
        }
      },
    );
  }

  traceParent(): string | null {
    const carrier: Record<string, string> = {};
    this.#propagator.inject(context.active(), carrier, defaultTextMapSetter);
    return carrier['traceparent'] ?? null;
  }

  traceId(): string | null {
    const spanContext = trace.getSpanContext(context.active());
    return spanContext && isSpanContextValid(spanContext) ? spanContext.traceId : null;
  }

  count(metric: CounterName, value: number, attributes?: TelemetryAttributes): void {
    this.#instrument(this.#counters, metric, (name, options) =>
      this.#meter.createCounter(name, options),
    ).add(value, attributes);
  }

  record(metric: HistogramName, value: number, attributes?: TelemetryAttributes): void {
    this.#instrument(this.#histograms, metric, (name, options) =>
      this.#meter.createHistogram(name, options),
    ).record(value, attributes);
  }

  gauge(metric: GaugeName, value: number, attributes?: TelemetryAttributes): void {
    this.#instrument(this.#gauges, metric, (name, options) =>
      this.#meter.createGauge(name, options),
    ).record(value, attributes);
  }

  /** Sends what is buffered: spans not yet exported and the latest metrics. */
  async flush(): Promise<void> {
    await Promise.all([this.#tracerProvider.forceFlush(), this.#meterProvider.forceFlush()]);
  }

  /** Flushes, then stops exporting. */
  async shutdown(): Promise<void> {
    await Promise.allSettled([this.#tracerProvider.shutdown(), this.#meterProvider.shutdown()]);
  }

  /** The context a `traceparent` continues; a malformed one starts a new trace. */
  #contextOf(traceParent: string): Context {
    return this.#propagator.extract(
      ROOT_CONTEXT,
      { traceparent: traceParent },
      defaultTextMapGetter,
    );
  }

  #instrument<I>(
    made: Map<MetricName, I>,
    metric: MetricName,
    make: (name: string, options: { description: string; unit: string }) => I,
  ): I {
    let instrument = made.get(metric);
    if (instrument === undefined) {
      const { description, unit } = METRICS[metric];
      instrument = make(metric, { description, unit });
      made.set(metric, instrument);
    }
    return instrument;
  }
}

function wrapped(span: OtelSpan): Span {
  return {
    rename: (name) => {
      span.updateName(name);
    },
    setAttributes: (attributes) => {
      span.setAttributes(attributes);
    },
    fail: (code) => {
      span.setAttribute('error.type', code);
      span.setStatus({ code: SpanStatusCode.ERROR });
    },
  };
}

export interface OtlpOptions {
  /** The collector's base URL; traces go to `/v1/traces` and metrics to `/v1/metrics` under it. */
  readonly endpoint: string;
  /** Sent with every export, such as the backend's `Authorization`. */
  readonly headers: Readonly<Record<string, string>>;
  readonly serviceName: string;
  /** Where the SDK's own export problems are logged. */
  readonly logger: Logger;
}

/**
 * Reads `OTEL_EXPORTER_OTLP_HEADERS`: `key=value` pairs separated by commas, whose values may be
 * percent-encoded, as OpenTelemetry's own SDKs read it.
 */
export function parseOtlpHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const pair of raw.split(',')) {
    const at = pair.indexOf('=');
    if (at <= 0) continue;
    const key = pair.slice(0, at).trim();
    const value = pair.slice(at + 1).trim();
    if (key === '' || value === '') continue;
    try {
      headers[key] = decodeURIComponent(value);
    } catch {
      headers[key] = value;
    }
  }
  return headers;
}

let diagnosticsSet = false;

/** Traces and metrics exported over OTLP/HTTP (#59): spans in batches, metrics every minute. */
export function createOtlpTelemetry(options: OtlpOptions): OtelTelemetry {
  if (!diagnosticsSet) {
    // The SDK reports a failed export through its own logger, which is silent by default.
    const warn = (message: string) => {
      options.logger.warn({ source: 'opentelemetry', detail: message }, 'telemetry export problem');
    };
    diag.setLogger(
      {
        error: warn,
        warn,
        info: () => undefined,
        debug: () => undefined,
        verbose: () => undefined,
      },
      DiagLogLevel.WARN,
    );
    diagnosticsSet = true;
  }
  const base = options.endpoint.replace(/\/+$/, '');
  const headers = { ...options.headers };
  return new OtelTelemetry({
    serviceName: options.serviceName,
    spanProcessor: new BatchSpanProcessor({
      exporter: new OTLPTraceExporter({ url: `${base}/v1/traces`, headers }),
    }),
    metricReader: new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter({ url: `${base}/v1/metrics`, headers }),
      exportIntervalMillis: METRIC_EXPORT_INTERVAL_MS,
    }),
  });
}
