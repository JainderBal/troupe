import { DataPointType, type MetricData, MetricReader } from '@opentelemetry/sdk-metrics';
import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace';
import { OtelTelemetry } from '../infra/telemetry.js';

/** Reads metrics only when a test asks, after the work it checks. */
class CollectingMetricReader extends MetricReader {
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }

  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
}

/** One series of a metric, as a test checks it. */
export interface MetricPoint {
  readonly name: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  /** A counter's total, a gauge's last value, or how many values a histogram recorded. */
  readonly value: number;
}

function pointsOf(metric: MetricData): MetricPoint[] {
  const { name } = metric.descriptor;
  switch (metric.dataPointType) {
    case DataPointType.HISTOGRAM:
      return metric.dataPoints.map((point) => ({
        name,
        attributes: { ...point.attributes },
        value: point.value.count,
      }));
    case DataPointType.EXPONENTIAL_HISTOGRAM:
      return metric.dataPoints.map((point) => ({
        name,
        attributes: { ...point.attributes },
        value: point.value.count,
      }));
    case DataPointType.GAUGE:
    case DataPointType.SUM:
      return metric.dataPoints.map((point) => ({
        name,
        attributes: { ...point.attributes },
        value: point.value,
      }));
  }
}

/**
 * The real OpenTelemetry adapter (#59), keeping every finished span and every metric in memory
 * instead of exporting them.
 */
export function createRecordingTelemetry() {
  const exporter = new InMemorySpanExporter();
  const reader = new CollectingMetricReader();
  const telemetry = new OtelTelemetry({
    serviceName: 'troupe-test',
    spanProcessor: new SimpleSpanProcessor({ exporter }),
    metricReader: reader,
  });
  return {
    telemetry,
    /** Finished spans, in the order they ended. */
    spans: (): readonly ReadableSpan[] => exporter.getFinishedSpans(),
    /** Forgets the spans so far. */
    reset: () => {
      exporter.reset();
    },
    async metrics(): Promise<MetricPoint[]> {
      const { resourceMetrics } = await reader.collect();
      return resourceMetrics.scopeMetrics.flatMap(({ metrics }) => metrics.flatMap(pointsOf));
    },
  };
}
