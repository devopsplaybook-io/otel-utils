import { diag, DiagLogLevel, type DiagLogger } from "@opentelemetry/api";
import type {
  ConfigOTelInterface,
  DiagLogLevelName,
} from "../models/ConfigOTelInterface";
import { normalizeDiagLogLevel } from "./configValidation";

type ActiveDiagLogLevelName = Exclude<DiagLogLevelName, "none">;

export const DIAG_LEVEL_VALUES: Record<ActiveDiagLogLevelName, DiagLogLevel> = {
  error: DiagLogLevel.ERROR,
  warn: DiagLogLevel.WARN,
  info: DiagLogLevel.INFO,
  debug: DiagLogLevel.DEBUG,
  verbose: DiagLogLevel.VERBOSE,
};

const PREFIX = "[otel-utils][otel-diag]";
const REDACTED = "[REDACTED]";

function stringify(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value instanceof Error) {
    return value.stack ?? value.message;
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function collectRedactionSecrets(
  config: Pick<
    ConfigOTelInterface,
    | "OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER"
    | "OPENTELEMETRY_COLLECTOR_HTTP_HEADERS"
  >,
): string[] {
  const secrets = new Set<string>();
  const addSecret = (value: unknown): void => {
    if (typeof value === "string" && value.length > 0) {
      secrets.add(value);
    }
  };
  addSecret(config.OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER?.trim());
  const headers = config.OPENTELEMETRY_COLLECTOR_HTTP_HEADERS as unknown;
  if (
    typeof headers === "object" &&
    headers !== null &&
    !Array.isArray(headers)
  ) {
    for (const [name, value] of Object.entries(
      headers as Record<string, unknown>,
    )) {
      if (name.toLowerCase() !== "authorization" || typeof value !== "string") {
        continue;
      }
      const trimmed = value.trim();
      if (trimmed.length === 0) {
        continue;
      }
      secrets.add(trimmed);
      const separatorIndex = trimmed.indexOf(" ");
      if (separatorIndex !== -1) {
        const credential = trimmed.slice(separatorIndex + 1).trim();
        if (credential.length > 0) {
          secrets.add(credential);
        }
      }
    }
  }
  return [...secrets].sort((left, right) => right.length - left.length);
}

/**
 * Builds a `DiagLogger` that writes to the console and redacts the configured
 * collector secrets from every logged argument. Console methods are looked up
 * at call time so they can be spied on and so nothing is cached at import.
 */
export function createRedactingConsoleLogger(
  tokenOrTokens?: string | readonly string[],
): DiagLogger {
  const candidates =
    typeof tokenOrTokens === "string" ? [tokenOrTokens] : (tokenOrTokens ?? []);
  const secrets = [...candidates]
    .filter((secret) => typeof secret === "string" && secret.length > 0)
    .sort((left, right) => right.length - left.length);
  const format = (args: unknown[]): string => {
    let message = args.map(stringify).join(" ");
    for (const secret of secrets) {
      message = message.split(secret).join(REDACTED);
    }
    return `${PREFIX} ${message}`;
  };
  return {
    error: (...args: unknown[]) => console.error(format(args)),
    warn: (...args: unknown[]) => console.warn(format(args)),
    info: (...args: unknown[]) => console.info(format(args)),
    debug: (...args: unknown[]) => console.debug(format(args)),
    verbose: (...args: unknown[]) => console.trace(format(args)),
  };
}

/**
 * Installs a console `DiagLogger` when `OPENTELEMETRY_DIAG_LOG_LEVEL` is set
 * to an active level. The default `"none"` leaves the process-global diag
 * logger untouched. Never throws, so it cannot break provider initialisation.
 */
export function configureDiagnostics(
  config: Pick<
    ConfigOTelInterface,
    | "OPENTELEMETRY_DIAG_LOG_LEVEL"
    | "OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER"
    | "OPENTELEMETRY_COLLECTOR_HTTP_HEADERS"
  >,
): void {
  const level = normalizeDiagLogLevel(config.OPENTELEMETRY_DIAG_LOG_LEVEL);
  if (level === "none") {
    return;
  }
  diag.setLogger(
    createRedactingConsoleLogger(collectRedactionSecrets(config)),
    {
      logLevel: DIAG_LEVEL_VALUES[level],
      suppressOverrideMessage: true,
    },
  );
}
