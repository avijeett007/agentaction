/**
 * OpenTelemetry tracing. Off unless you ask for it.
 *
 * This is an open-source server that people run on their own machines, so
 * observability is opt-in: with `OTEL_ENABLED` unset the SDK is never loaded,
 * nothing is exported, and no telemetry package needs to be reachable. Set it
 * to `true` and point `OTEL_EXPORTER_OTLP_ENDPOINT` at any OTLP/HTTP collector
 * — SigNoz, Jaeger, Grafana, Honeycomb, whatever you run.
 *
 * It must be imported BEFORE anything else, because the auto-instrumentations
 * patch http, express and pg as those modules are first required.
 *
 *   OTEL_ENABLED=true
 *   OTEL_EXPORTER_OTLP_ENDPOINT=https://otel.example.com/v1/traces
 *   OTEL_SERVICE_NAME=agentaction-server          # optional
 *   OTEL_EXPORTER_OTLP_HEADERS=key=value,key2=v2  # optional, for hosted collectors
 *
 * The dependencies are optional: they are required lazily inside the guard, so
 * a deployment that never enables this does not need them installed at all.
 */

let started: unknown = null;

export function initializeTracing(): unknown {
  if (started) return started;

  if (process.env.OTEL_ENABLED !== 'true') return null;

  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint) {
    // A loud line rather than a silent no-op: someone asked for tracing and is
    // not going to get it, and a missing endpoint is the likeliest reason.
    console.warn('[otel] OTEL_ENABLED=true but OTEL_EXPORTER_OTLP_ENDPOINT is unset — tracing is OFF');
    return null;
  }

  try {
    /* eslint-disable @typescript-eslint/no-var-requires */
    const { NodeSDK } = require('@opentelemetry/sdk-node');
    const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
    const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
    /* eslint-enable @typescript-eslint/no-var-requires */

    // `k=v,k2=v2`, the shape the OTEL spec defines for this variable.
    const headers: Record<string, string> = {};
    for (const pair of (process.env.OTEL_EXPORTER_OTLP_HEADERS || '').split(',')) {
      const i = pair.indexOf('=');
      if (i > 0) headers[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
    }

    const sdk = new NodeSDK({
      serviceName: process.env.OTEL_SERVICE_NAME || 'agentaction-server',
      traceExporter: new OTLPTraceExporter({ url: endpoint, headers }),
      instrumentations: [
        getNodeAutoInstrumentations({
          // Every read and write of every file is noise, not signal.
          '@opentelemetry/instrumentation-fs': { enabled: false },
        }),
      ],
    });

    sdk.start();
    started = sdk;
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'info',
        message: 'tracing enabled',
        endpoint,
        service: process.env.OTEL_SERVICE_NAME || 'agentaction-server',
      }),
    );
    return sdk;
  } catch (err) {
    // Telemetry must never be the reason approvals stop working.
    console.warn('[otel] tracing failed to start; continuing without it:', (err as Error).message);
    return null;
  }
}

export async function shutdownTracing(): Promise<void> {
  const sdk = started as { shutdown?: () => Promise<void> } | null;
  if (!sdk?.shutdown) return;
  try {
    await sdk.shutdown();
  } catch {
    // Shutting down is best effort; never hold the process open for it.
  }
}
