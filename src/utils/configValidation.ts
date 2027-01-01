import type {
  Compression,
  ConfigOTelInterface,
  ConsoleLogMode,
  DiagLogLevelName,
  LogLevel,
  ResourceAttributeValue,
  TraceSampler,
} from "../models/ConfigOTelInterface";

const DEFAULT_TRACE_SAMPLER: TraceSampler = "parentbased_always_on";

const TRACE_SAMPLERS: readonly TraceSampler[] = [
  "always_on",
  "always_off",
  "traceidratio",
  "parentbased_always_on",
  "parentbased_always_off",
  "parentbased_traceidratio",
];

const RATIO_TRACE_SAMPLERS: readonly TraceSampler[] = [
  "traceidratio",
  "parentbased_traceidratio",
];

const DIAG_LOG_LEVELS: readonly DiagLogLevelName[] = [
  "none",
  "error",
  "warn",
  "info",
  "debug",
  "verbose",
];

function coerceFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") {
      return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

const HEADER_NAME_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

// Node timers use a 32-bit signed integer for the delay: larger values emit
// TimeoutOverflowWarning and fire after ~1 ms instead of waiting.
export const MAX_TIMER_MILLIS = 2_147_483_647;
export const MAX_EXPORT_INTERVAL_SECONDS = Math.floor(MAX_TIMER_MILLIS / 1000);

export function containsControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) <= 0x1f || value.charCodeAt(index) === 0x7f) {
      return true;
    }
  }
  return false;
}

export function isValidHeaderName(name: string): boolean {
  return HEADER_NAME_TOKEN_RE.test(name);
}

export function isValidHeaderValue(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f || code > 0xff) {
      return false;
    }
  }
  return true;
}

export function validateServiceIdentity(
  config: Pick<ConfigOTelInterface, "SERVICE_ID" | "VERSION">,
): { SERVICE_ID: string; VERSION: string } {
  if (
    typeof config.SERVICE_ID !== "string" ||
    config.SERVICE_ID.trim() === ""
  ) {
    throw new Error("[otel-utils] SERVICE_ID must be a non-empty string");
  }
  if (typeof config.VERSION !== "string" || config.VERSION.trim() === "") {
    throw new Error("[otel-utils] VERSION must be a non-empty string");
  }
  return {
    SERVICE_ID: config.SERVICE_ID.trim(),
    VERSION: config.VERSION.trim(),
  };
}

export function resolveTraceSampler(
  samplerValue: unknown,
  ratioValue: unknown,
): { sampler: TraceSampler; ratio: number } {
  const sampler = normalizeTraceSampler(samplerValue);
  if (!RATIO_TRACE_SAMPLERS.includes(sampler)) {
    return { sampler, ratio: 1 };
  }
  return { sampler, ratio: normalizeTraceSamplerRatio(ratioValue) };
}

function normalizeTraceSampler(value: unknown): TraceSampler {
  if (
    value === undefined ||
    (typeof value === "string" && value.trim() === "")
  ) {
    return DEFAULT_TRACE_SAMPLER;
  }
  if (TRACE_SAMPLERS.includes(value as TraceSampler)) {
    return value as TraceSampler;
  }
  console.warn(
    `[otel-utils] Invalid OPENTELEMETRY_TRACES_SAMPLER value "${String(value)}"; expected ${TRACE_SAMPLERS.map(
      (sampler) => `"${sampler}"`,
    ).join(", ")}. Defaulting to "${DEFAULT_TRACE_SAMPLER}".`,
  );
  return DEFAULT_TRACE_SAMPLER;
}

function normalizeTraceSamplerRatio(value: unknown): number {
  const ratio = coerceFiniteNumber(value);
  if (ratio !== undefined && ratio >= 0 && ratio <= 1) {
    return ratio;
  }
  console.warn(
    `[otel-utils] Invalid OPENTELEMETRY_TRACES_SAMPLER_ARG value "${String(value)}"; expected a number between 0 and 1. Defaulting to 1.`,
  );
  return 1;
}

export function normalizeResourceAttributes(
  value: unknown,
): Record<string, ResourceAttributeValue> {
  if (value === undefined) {
    return {};
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(
      "[otel-utils] OPENTELEMETRY_RESOURCE_ATTRIBUTES must be an object mapping attribute names to string, number or boolean values",
    );
  }
  const attributes: Record<string, ResourceAttributeValue> = {};
  for (const [name, attributeValue] of Object.entries(value)) {
    if (
      typeof attributeValue !== "string" &&
      typeof attributeValue !== "boolean" &&
      !(typeof attributeValue === "number" && Number.isFinite(attributeValue))
    ) {
      throw new Error(
        `[otel-utils] OPENTELEMETRY_RESOURCE_ATTRIBUTES["${name}"] must be a string, number or boolean`,
      );
    }
    Object.defineProperty(attributes, name, {
      value: attributeValue,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return attributes;
}

export function normalizeOptionalIdentityValue(
  value: unknown,
  variableName: string,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`[otel-utils] ${variableName} must be a string when set`);
  }
  if (value.trim() === "") {
    return undefined;
  }
  return value.trim();
}

export function normalizeExportIntervalSeconds(
  value: unknown,
  defaultSeconds: number,
): number {
  const seconds = coerceFiniteNumber(value);
  if (seconds === undefined) {
    return defaultSeconds;
  }
  return Math.min(MAX_EXPORT_INTERVAL_SECONDS, Math.max(1, seconds));
}

export function normalizePositiveInteger(
  value: unknown,
  defaultValue: number,
): number {
  const integer = coerceFiniteNumber(value);
  if (integer === undefined || !Number.isInteger(integer) || integer <= 0) {
    return defaultValue;
  }
  return integer;
}

export function normalizeTimerMillis(
  value: unknown,
  defaultValue: number,
): number {
  return Math.min(
    normalizePositiveInteger(value, defaultValue),
    MAX_TIMER_MILLIS,
  );
}

export function normalizeConsoleLogMode(value: unknown): ConsoleLogMode {
  if (value === "always" || value === "fallback" || value === "never") {
    return value;
  }
  if (value !== undefined) {
    console.warn(
      `[otel-utils] Invalid OPENTELEMETRY_CONSOLE_LOG_MODE value "${String(value)}"; expected "always", "fallback" or "never". Defaulting to "always".`,
    );
  }
  return "always";
}

export function validateCollectorUrl(
  value: unknown,
  variableName: string,
): void {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(
      `[otel-utils] ${variableName} must be a non-empty valid http(s) URL, got "${String(value)}"`,
    );
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(
      `[otel-utils] ${variableName} must be a valid http(s) URL, got "${value}"`,
    );
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.hostname === ""
  ) {
    throw new Error(
      `[otel-utils] ${variableName} must be a valid http(s) URL, got "${value}"`,
    );
  }
}

export function normalizeHeaders(value: unknown): Record<string, string> {
  if (value === undefined) {
    return {};
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(
      "[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_HEADERS must be an object mapping header names to strings",
    );
  }
  const headers: Record<string, string> = {};
  for (const [name, headerValue] of Object.entries(value)) {
    if (!isValidHeaderName(name)) {
      throw new Error(
        `[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_HEADERS header name ${JSON.stringify(name)} must be a valid HTTP header name (RFC 7230 token)`,
      );
    }
    if (typeof headerValue !== "string") {
      throw new Error(
        `[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_HEADERS["${name}"] must be a string`,
      );
    }
    if (containsControlCharacters(headerValue)) {
      throw new Error(
        `[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_HEADERS["${name}"] must not contain CR/LF or other control characters`,
      );
    }
    if (!isValidHeaderValue(headerValue)) {
      throw new Error(
        `[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_HEADERS["${name}"] must contain only ISO-8859-1 characters allowed in an HTTP header value`,
      );
    }
    Object.defineProperty(headers, name, {
      value: headerValue,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return headers;
}

export function normalizeCompression(value: unknown): Compression {
  if (value === "gzip" || value === "none") {
    return value;
  }
  if (value !== undefined) {
    console.warn(
      `[otel-utils] Invalid OPENTELEMETRY_COLLECTOR_HTTP_COMPRESSION value "${String(value)}"; expected "gzip" or "none". Defaulting to "none".`,
    );
  }
  return "none";
}

/**
 * Clamps the metrics export timeout to the export interval so
 * `PeriodicExportingMetricReader` always receives timeout <= interval.
 * Both inputs are expected to be normalized (capped at `MAX_TIMER_MILLIS`),
 * so the result is always a valid Node timer value.
 */
export function resolveMetricExportTimeout(
  timeoutMillis: number,
  intervalMillis: number,
): number {
  if (timeoutMillis <= intervalMillis) {
    return timeoutMillis;
  }
  console.warn(
    `[otel-utils] OPENTELEMETRY_COLLECTOR_EXPORT_METRICS_TIMEOUT_MILLIS (${timeoutMillis} ms) exceeds the metrics export interval (${intervalMillis} ms); clamping the export timeout to ${intervalMillis} ms.`,
  );
  return intervalMillis;
}

export function normalizeLogLevel(value: unknown): LogLevel {
  if (
    value === "trace" ||
    value === "debug" ||
    value === "info" ||
    value === "warn" ||
    value === "error"
  ) {
    return value;
  }
  if (value !== undefined) {
    console.warn(
      `[otel-utils] Invalid OPENTELEMETRY_LOG_LEVEL value "${String(value)}"; expected "trace", "debug", "info", "warn" or "error". Defaulting to "info".`,
    );
  }
  return "info";
}

export function normalizeDiagLogLevel(value: unknown): DiagLogLevelName {
  if (
    value === undefined ||
    (typeof value === "string" && value.trim() === "")
  ) {
    return "none";
  }
  if (DIAG_LOG_LEVELS.includes(value as DiagLogLevelName)) {
    return value as DiagLogLevelName;
  }
  console.warn(
    `[otel-utils] Invalid OPENTELEMETRY_DIAG_LOG_LEVEL value "${String(value)}"; expected "none", "error", "warn", "info", "debug" or "verbose". Defaulting to "none".`,
  );
  return "none";
}
