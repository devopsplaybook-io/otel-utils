import { CompressionAlgorithm } from "@opentelemetry/otlp-exporter-base";
import type { ConfigOTelInterface } from "../models/ConfigOTelInterface";
import {
  containsControlCharacters,
  isValidHeaderValue,
  normalizeCompression,
  normalizeHeaders,
  normalizeTimerMillis,
  validateCollectorUrl,
} from "./configValidation";

export interface CollectorExporterOptions {
  url: string;
  headers: Record<string, string>;
  timeoutMillis: number;
  compression: CompressionAlgorithm;
}

export function buildCollectorExporterOptions(
  url: string,
  config: ConfigOTelInterface,
  variableName: string,
): CollectorExporterOptions {
  validateCollectorUrl(url, variableName);

  const authorization =
    config.OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER?.trim();
  if (authorization) {
    if (containsControlCharacters(authorization)) {
      throw new Error(
        "[otel-utils] OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER must not contain CR/LF or other control characters",
      );
    }
    if (!isValidHeaderValue(`Bearer ${authorization}`)) {
      throw new Error(
        "[otel-utils] OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER must contain only ISO-8859-1 characters allowed in an HTTP header value",
      );
    }
  }

  const headers = normalizeHeaders(config.OPENTELEMETRY_COLLECTOR_HTTP_HEADERS);
  if (authorization) {
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === "authorization") {
        delete headers[name];
      }
    }
    headers["Authorization"] = `Bearer ${authorization}`;
  }

  const hasAuthorizationHeader = Object.keys(headers).some(
    (name) => name.toLowerCase() === "authorization",
  );
  if (hasAuthorizationHeader && new URL(url).protocol === "http:") {
    console.warn(
      authorization
        ? `[otel-utils] ${variableName} uses plain HTTP; the bearer token from OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER is sent unencrypted. Prefer an https:// endpoint.`
        : `[otel-utils] ${variableName} uses plain HTTP; the Authorization header from OPENTELEMETRY_COLLECTOR_HTTP_HEADERS is sent unencrypted. Prefer an https:// endpoint.`,
    );
  }

  return {
    url,
    headers,
    timeoutMillis: normalizeTimerMillis(
      config.OPENTELEMETRY_COLLECTOR_HTTP_TIMEOUT_MILLIS,
      10000,
    ),
    compression:
      normalizeCompression(config.OPENTELEMETRY_COLLECTOR_HTTP_COMPRESSION) ===
      "gzip"
        ? CompressionAlgorithm.GZIP
        : CompressionAlgorithm.NONE,
  };
}
