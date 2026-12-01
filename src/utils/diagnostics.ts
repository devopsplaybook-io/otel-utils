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

/**
 * Builds a `DiagLogger` that writes to the console and redacts the collector
 * bearer token from every logged argument. Console methods are looked up at
 * call time so they can be spied on and so nothing is cached at import.
 */
export function createRedactingConsoleLogger(token?: string): DiagLogger {
  const format = (args: unknown[]): string => {
    const message = args.map(stringify).join(" ");
    const redacted =
      token && token.length > 0 ? message.split(token).join(REDACTED) : message;
    return `${PREFIX} ${redacted}`;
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
  >,
): void {
  const level = normalizeDiagLogLevel(config.OPENTELEMETRY_DIAG_LOG_LEVEL);
  if (level === "none") {
    return;
  }
  diag.setLogger(
    createRedactingConsoleLogger(
      config.OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER,
    ),
    {
      logLevel: DIAG_LEVEL_VALUES[level],
      suppressOverrideMessage: true,
    },
  );
}
