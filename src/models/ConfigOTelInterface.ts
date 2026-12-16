export type ConsoleLogMode = "always" | "fallback" | "never";

export type LogLevel = "trace" | "debug" | "info" | "warn" | "error";

export type Compression = "gzip" | "none";

export type DiagLogLevelName =
  "none" | "error" | "warn" | "info" | "debug" | "verbose";

export type TraceSampler =
  | "always_on"
  | "always_off"
  | "traceidratio"
  | "parentbased_always_on"
  | "parentbased_always_off"
  | "parentbased_traceidratio";

export type ResourceAttributeValue = string | number | boolean;

export type NumericConfigValue = number | string;

export interface ConfigOTelInterface {
  SERVICE_ID: string;
  VERSION: string;
  SERVICE_INSTANCE_ID?: string;
  DEPLOYMENT_ENVIRONMENT_NAME?: string;
  OPENTELEMETRY_RESOURCE_ATTRIBUTES?: Record<string, ResourceAttributeValue>;
  OPENTELEMETRY_TRACES_SAMPLER?: TraceSampler;
  OPENTELEMETRY_TRACES_SAMPLER_ARG?: NumericConfigValue;
  OPENTELEMETRY_COLLECTOR_HTTP_TRACES?: string;
  OPENTELEMETRY_COLLECTOR_HTTP_METRICS?: string;
  OPENTELEMETRY_COLLECTOR_HTTP_LOGS?: string;
  OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_INTERVAL_SECONDS?: NumericConfigValue;
  OPENTELEMETRY_COLLECTOR_EXPORT_METRICS_INTERVAL_SECONDS?: NumericConfigValue;
  OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_MAX_QUEUE_SIZE?: NumericConfigValue;
  OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_MAX_BATCH_SIZE?: NumericConfigValue;
  OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_TIMEOUT_MILLIS?: NumericConfigValue;
  OPENTELEMETRY_COLLECTOR_EXPORT_TRACES_INTERVAL_SECONDS?: NumericConfigValue;
  OPENTELEMETRY_COLLECTOR_EXPORT_TRACES_MAX_QUEUE_SIZE?: NumericConfigValue;
  OPENTELEMETRY_COLLECTOR_EXPORT_TRACES_MAX_BATCH_SIZE?: NumericConfigValue;
  OPENTELEMETRY_COLLECTOR_EXPORT_TRACES_TIMEOUT_MILLIS?: NumericConfigValue;
  OPENTELEMETRY_COLLECTOR_EXPORT_METRICS_TIMEOUT_MILLIS?: NumericConfigValue;
  OPENTELEMETRY_COLLECTOR_EXPORT_METRICS_CONCURRENCY_LIMIT?: NumericConfigValue;
  OPENTELEMETRY_COLLECTOR_HTTP_HEADERS?: Record<string, string>;
  OPENTELEMETRY_COLLECTOR_HTTP_TIMEOUT_MILLIS?: NumericConfigValue;
  OPENTELEMETRY_COLLECTOR_HTTP_COMPRESSION?: Compression;
  OPENTELEMETRY_CONSOLE_LOG_MODE?: ConsoleLogMode;
  OPENTELEMETRY_LOG_LEVEL?: LogLevel;
  OPENTELEMETRY_DIAG_LOG_LEVEL?: DiagLogLevelName;
  OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER?: string;
}
