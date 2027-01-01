import {
  context,
  createContextKey,
  defaultTextMapGetter,
  defaultTextMapSetter,
  isSpanContextValid,
  ROOT_CONTEXT,
  trace,
  Tracer,
} from "@opentelemetry/api";
import type { Context, Span as ApiSpan, SpanOptions } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { AWSXRayIdGenerator } from "@opentelemetry/id-generator-aws-xray";
import {
  AlwaysOffSampler,
  AlwaysOnSampler,
  BatchSpanProcessor,
  ParentBasedSampler,
  type Sampler,
  type Span,
  TraceIdRatioBasedSampler,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import {
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_ROUTE,
} from "@opentelemetry/semantic-conventions";
import type { ConfigOTelInterface } from "./models/ConfigOTelInterface";
import {
  normalizeExportIntervalSeconds,
  normalizePositiveInteger,
  normalizeTimerMillis,
  resolveTraceSampler,
  validateServiceIdentity,
} from "./utils/configValidation";
import {
  createOTelResource,
  resolveResourceOptions,
} from "./utils/createResource";
import { buildCollectorExporterOptions } from "./utils/exporterConfig";
import { configureDiagnostics } from "./utils/diagnostics";
import { isOTelTestExportSuppressed } from "./utils/testMode";

let globalTracerProvider: TracerProvider | undefined;
let managedContextManager: AsyncLocalStorageContextManager | undefined;
let contextManagerWarningEmitted = false;
const CONTEXT_MANAGER_PROBE_KEY = createContextKey(
  "otel-utils.context-manager-probe",
);

function getRegisteredTracerProvider(): unknown {
  const provider = trace.getTracerProvider() as unknown as {
    getDelegate?: () => unknown;
  };
  return typeof provider.getDelegate === "function"
    ? provider.getDelegate()
    : provider;
}

const ALREADY_REGISTERED_WARNING =
  "[otel-utils] A global tracer provider is already registered; StandardTracer will not replace it. This instance still exports spans through its own provider, but trace.getTracer() keeps using the existing provider.";

/**
 * Options accepted by {@link StandardTracer.startSpan}. This is the
 * OpenTelemetry API `SpanOptions`: `kind`, `attributes`, `links`, `startTime`
 * and `root`.
 *
 * Providing options means the caller describes the span itself: the
 * parentless default attributes (`http.request.method=BACKEND` and the
 * synthetic `http.route`) are not added. `links` and `startTime` can only be
 * set at span creation, not afterwards.
 *
 * `sanitizeSpanName` (default `true`) applies {@link sanitizeSpanName} to the
 * span name, replacing every character outside `[a-zA-Z0-9-_/]` with `_`.
 * Set it to `false` to keep the span name verbatim (for example an HTTP
 * semantic-convention `{method} {route}` name such as `GET /api/files/:id`);
 * the flag is consumed by {@link StandardTracer.startSpan} and never forwarded
 * to the OpenTelemetry SDK.
 */
export interface StandardTracerStartSpanOptions extends SpanOptions {
  sanitizeSpanName?: boolean;
}

function toSpanOptions(
  options: StandardTracerStartSpanOptions | undefined,
): SpanOptions | undefined {
  if (!options) {
    return undefined;
  }
  const spanOptions: StandardTracerStartSpanOptions = { ...options };
  delete spanOptions.sanitizeSpanName;
  return spanOptions;
}

function buildSampler(config: ConfigOTelInterface): Sampler {
  const { sampler, ratio } = resolveTraceSampler(
    config.OPENTELEMETRY_TRACES_SAMPLER,
    config.OPENTELEMETRY_TRACES_SAMPLER_ARG,
  );
  switch (sampler) {
    case "always_on":
      return new AlwaysOnSampler();
    case "always_off":
      return new AlwaysOffSampler();
    case "traceidratio":
      return new TraceIdRatioBasedSampler(ratio);
    case "parentbased_always_off":
      return new ParentBasedSampler({ root: new AlwaysOffSampler() });
    case "parentbased_traceidratio":
      return new ParentBasedSampler({
        root: new TraceIdRatioBasedSampler(ratio),
      });
    case "parentbased_always_on":
    default:
      return new ParentBasedSampler({ root: new AlwaysOnSampler() });
  }
}

const SPAN_NAME_SANITIZE_RE = /[^a-zA-Z0-9-_/]/g;

/**
 * Replaces every character outside `[a-zA-Z0-9-_/]` with `_`, the span-name
 * sanitisation applied by `StandardTracer.startSpan`.
 */
export function sanitizeSpanName(name: string): string {
  return name.replace(SPAN_NAME_SANITIZE_RE, "_");
}

/**
 * Creates spans through a `TracerProvider` owned by this instance.
 *
 * Single-instance contract: create one `StandardTracer` per process. A second
 * instance keeps working locally (it exports through its own provider) but
 * never replaces the global provider registered by the first one.
 * Re-initialisation is only supported by `StandardLogger`; a `StandardTracer`
 * is configured once, in its constructor.
 */
export class StandardTracer {
  private static readonly PROPAGATOR = new W3CTraceContextPropagator();

  private traceProvider: TracerProvider;
  private tracer: Tracer;
  private serviceVersion: string;
  private serviceName: string;
  private ownsGlobalProvider = false;
  private shutdownPromise?: Promise<void>;

  constructor(config: ConfigOTelInterface) {
    const { SERVICE_ID: serviceName, VERSION: serviceVersion } =
      validateServiceIdentity(config);
    this.serviceName = serviceName;
    this.serviceVersion = serviceVersion;
    const spanProcessors = [];

    if (
      config.OPENTELEMETRY_COLLECTOR_HTTP_TRACES &&
      !isOTelTestExportSuppressed()
    ) {
      const exporter = new OTLPTraceExporter(
        buildCollectorExporterOptions(
          config.OPENTELEMETRY_COLLECTOR_HTTP_TRACES,
          config,
          "OPENTELEMETRY_COLLECTOR_HTTP_TRACES",
        ),
      );
      spanProcessors.push(
        new BatchSpanProcessor({
          exporter,
          scheduledDelayMillis:
            normalizeExportIntervalSeconds(
              config.OPENTELEMETRY_COLLECTOR_EXPORT_TRACES_INTERVAL_SECONDS,
              5,
            ) * 1000,
          maxQueueSize: normalizePositiveInteger(
            config.OPENTELEMETRY_COLLECTOR_EXPORT_TRACES_MAX_QUEUE_SIZE,
            2048,
          ),
          maxExportBatchSize: normalizePositiveInteger(
            config.OPENTELEMETRY_COLLECTOR_EXPORT_TRACES_MAX_BATCH_SIZE,
            512,
          ),
          exportTimeoutMillis: normalizeTimerMillis(
            config.OPENTELEMETRY_COLLECTOR_EXPORT_TRACES_TIMEOUT_MILLIS,
            30000,
          ),
        }),
      );
    }
    this.traceProvider = new TracerProvider({
      idGenerator: new AWSXRayIdGenerator(),
      sampler: buildSampler(config),
      resource: createOTelResource(
        this.serviceName,
        this.serviceVersion,
        resolveResourceOptions(config),
      ),
      spanProcessors,
    });
    // Only enable the process-global diag logger once the provider is built, so
    // a failed construction never changes global diagnostics state.
    configureDiagnostics(config);
    // Resolve the tracer from this instance's provider: the global API may be
    // owned by another instance and would silently export through it.
    this.tracer = this.traceProvider.getTracer(
      `${this.serviceName}:${this.serviceVersion}`,
    );
    this.registerGlobalProvider();
    initializeContextManager();
  }

  public shutdown(): Promise<void> {
    if (!this.shutdownPromise) {
      this.shutdownPromise = this.doShutdown();
    }
    return this.shutdownPromise;
  }

  public forceFlush(): Promise<void> {
    if (this.shutdownPromise) {
      return Promise.resolve();
    }
    return this.traceProvider.forceFlush();
  }

  /**
   * Creates a span. The span name is sanitized with {@link sanitizeSpanName}
   * unless `options.sanitizeSpanName` is `false`, in which case it is kept
   * verbatim.
   */
  public startSpan(
    name: string,
    parentSpan?: ApiSpan,
    options?: StandardTracerStartSpanOptions,
  ): Span {
    const spanName =
      options?.sanitizeSpanName === false ? name : sanitizeSpanName(name);
    const spanOptions = toSpanOptions(options);
    if (parentSpan) {
      return this.tracer.startSpan(
        spanName,
        spanOptions,
        trace.setSpan(context.active(), parentSpan),
      ) as Span;
    }
    if (spanOptions) {
      return this.tracer.startSpan(spanName, spanOptions) as Span;
    }
    const span = this.tracer.startSpan(spanName) as Span;
    span.setAttribute(ATTR_HTTP_REQUEST_METHOD, `BACKEND`);
    span.setAttribute(
      ATTR_HTTP_ROUTE,
      `${this.serviceName}-${this.serviceVersion}-${spanName}`,
    );
    return span;
  }

  /**
   * Runs `fn` with a span created through {@link startSpan} as the active
   * span, and ends the span when `fn` returns or throws (including when a
   * returned promise settles).
   */
  public withSpan<T>(
    name: string,
    fn: (span: Span) => T,
    options?: StandardTracerStartSpanOptions,
  ): T {
    const span = this.startSpan(name, undefined, options);
    let ended = false;
    const endSpan = (): void => {
      if (!ended) {
        ended = true;
        span.end();
      }
    };
    const activeContext = trace.setSpan(context.active(), span);
    let result: T;
    try {
      result = context.with(activeContext, () => fn(span));
    } catch (error) {
      endSpan();
      throw error;
    }
    if (isPromiseLike(result)) {
      return result.then(
        (value) => {
          endSpan();
          return value;
        },
        (error) => {
          endSpan();
          throw error;
        },
      ) as T;
    }
    endSpan();
    return result;
  }

  /**
   * Extracts the W3C trace context from incoming HTTP headers, returning a
   * context rooted at `ROOT_CONTEXT` that carries the remote parent span.
   * Header names are matched case-insensitively, array values are joined with
   * `,`; baggage is ignored.
   */
  public static extractHttpHeader<
    T extends object = Record<string, string | string[] | undefined>,
  >(headers: T): Context {
    const normalized: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers)) {
      if (typeof value === "string") {
        normalized[key.toLowerCase()] = value;
      } else if (Array.isArray(value)) {
        normalized[key.toLowerCase()] = value.join(",");
      }
    }
    return StandardTracer.PROPAGATOR.extract(
      ROOT_CONTEXT,
      normalized,
      defaultTextMapGetter,
    );
  }

  /**
   * Injects the W3C trace context of `spanOrContext` into `headers` and returns
   * it. `spanOrContext` may be an OpenTelemetry API `Span` or a `Context` (for
   * example the `Context` returned by {@link extractHttpHeader}).
   *
   * Existing header keys whose lowercased name is `traceparent` or `tracestate`
   * are removed before injecting, so a single lowercase pair is produced even
   * when the target headers already contain case variants. When a `Context`
   * carries no span (or the span context is invalid), nothing is injected and
   * `headers` is returned unchanged.
   *
   * The propagation context is built from the span alone (ROOT_CONTEXT), so
   * only traceparent/tracestate are injected; baggage is not propagated and an
   * existing `baggage` header is left untouched.
   */
  public static updateHttpHeader<T extends object = Record<string, string>>(
    spanOrContext: ApiSpan | Context,
    headers: T = {} as T,
  ): T {
    const spanContext =
      typeof (spanOrContext as ApiSpan).spanContext === "function"
        ? (spanOrContext as ApiSpan).spanContext()
        : trace.getSpanContext(spanOrContext as Context);
    if (!spanContext || !isSpanContextValid(spanContext)) {
      return headers;
    }
    for (const key of Object.keys(headers)) {
      const lowerKey = key.toLowerCase();
      if (lowerKey === "traceparent" || lowerKey === "tracestate") {
        delete (headers as Record<string, unknown>)[key];
      }
    }
    StandardTracer.PROPAGATOR.inject(
      trace.setSpanContext(ROOT_CONTEXT, spanContext),
      headers,
      defaultTextMapSetter,
    );
    return headers;
  }

  private registerGlobalProvider(): void {
    if (globalTracerProvider) {
      if (getRegisteredTracerProvider() === globalTracerProvider) {
        console.warn(ALREADY_REGISTERED_WARNING);
        return;
      }
      // The previous provider is no longer registered (disabled elsewhere).
      globalTracerProvider = undefined;
    }
    if (trace.setGlobalTracerProvider(this.traceProvider)) {
      globalTracerProvider = this.traceProvider;
      this.ownsGlobalProvider = true;
    } else {
      console.warn(ALREADY_REGISTERED_WARNING);
    }
  }

  private async doShutdown(): Promise<void> {
    try {
      await this.traceProvider.shutdown();
    } finally {
      if (
        this.ownsGlobalProvider &&
        getRegisteredTracerProvider() === this.traceProvider
      ) {
        trace.disable();
      }
      if (globalTracerProvider === this.traceProvider) {
        globalTracerProvider = undefined;
      }
      this.ownsGlobalProvider = false;
    }
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * `@opentelemetry/api` 1.10 exposes no `getGlobalContextManager()`, so probe the
 * active global manager with a sentinel value. A no-op manager returns
 * `ROOT_CONTEXT` and the probe is false.
 */
function isGlobalContextManagerInstalled(): boolean {
  return context.with(
    ROOT_CONTEXT.setValue(CONTEXT_MANAGER_PROBE_KEY, true),
    () => context.active().getValue(CONTEXT_MANAGER_PROBE_KEY) === true,
  );
}

function warnContextManagerAlreadyRegistered(): void {
  if (contextManagerWarningEmitted) {
    return;
  }
  contextManagerWarningEmitted = true;
  console.warn(
    "[otel-utils] A global context manager is already registered; StandardTracer will keep using it for context propagation.",
  );
}

function isManagedContextManagerActive(): boolean {
  if (!managedContextManager) {
    return false;
  }
  return managedContextManager.with(
    ROOT_CONTEXT.setValue(CONTEXT_MANAGER_PROBE_KEY, true),
    () => context.active().getValue(CONTEXT_MANAGER_PROBE_KEY) === true,
  );
}

/**
 * Installs the `AsyncLocalStorage` context manager unless a global manager is
 * already registered. The guard is derived from the live global state (not a
 * one-shot flag), so a manager disabled externally (e.g.
 * `NodeSDK.shutdown()` -> `context.disable()`) is re-installed on the next
 * construction. An externally registered manager is never replaced.
 */
function initializeContextManager(): void {
  if (isGlobalContextManagerInstalled()) {
    // Keep our own manager silently; warn once for an externally registered
    // manager, including one that took over after our manager was disabled.
    if (!isManagedContextManagerActive()) {
      warnContextManagerAlreadyRegistered();
    }
    return;
  }
  const contextManager = new AsyncLocalStorageContextManager();
  if (context.setGlobalContextManager(contextManager)) {
    contextManager.enable();
    managedContextManager = contextManager;
    return;
  }
  // Lost a race with another registration between the probe and the set.
  managedContextManager = undefined;
  warnContextManagerAlreadyRegistered();
}
