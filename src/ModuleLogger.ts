import { SeverityNumber } from "@opentelemetry/api";
import type { AttributeValue, Attributes, Span } from "@opentelemetry/api";
import type { ConsoleLogMode, LogLevel } from "./models/ConfigOTelInterface";
import { StandardLoggerInterface } from "./models/StandardLoggerInterface";

export type LogAttributes = Attributes;

export interface ModuleLoggerOptions {
  consoleMode?: ConsoleLogMode;
  attributes?: LogAttributes;
}

const MIN_SEVERITY: Record<LogLevel, SeverityNumber> = {
  trace: SeverityNumber.TRACE,
  debug: SeverityNumber.DEBUG,
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
};

const RESERVED_ATTRIBUTE_KEYS = new Set([
  "log.type",
  "log.module",
  "exception.type",
  "exception.message",
  "exception.stacktrace",
  "span.id",
  "trace.id",
]);

export class ModuleLogger {
  private module: string;
  private standardLogger: StandardLoggerInterface;
  private consoleModeOverride?: ConsoleLogMode;
  private attributes: Attributes;

  constructor(
    module: string,
    standardLogger: StandardLoggerInterface,
    options: ModuleLoggerOptions = {},
  ) {
    this.module = module;
    this.standardLogger = standardLogger;
    this.consoleModeOverride = options.consoleMode;
    this.attributes = normalizeAttributes(options.attributes);
  }

  public child(attributes?: LogAttributes): ModuleLogger {
    return new ModuleLogger(this.module, this.standardLogger, {
      consoleMode: this.consoleModeOverride,
      attributes: mergeAttributes(this.attributes, attributes),
    });
  }

  public trace(
    message: string,
    contextOrAttributes?: Span | LogAttributes,
    attributes?: LogAttributes,
  ): void {
    const resolved = resolveCallArguments(contextOrAttributes, attributes);
    this.display(
      "trace",
      message,
      SeverityNumber.TRACE,
      null,
      resolved.context,
      resolved.attributes,
    );
  }

  public debug(
    message: string,
    contextOrAttributes?: Span | LogAttributes,
    attributes?: LogAttributes,
  ): void {
    const resolved = resolveCallArguments(contextOrAttributes, attributes);
    this.display(
      "debug",
      message,
      SeverityNumber.DEBUG,
      null,
      resolved.context,
      resolved.attributes,
    );
  }

  public info(
    message: string,
    contextOrAttributes?: Span | LogAttributes,
    attributes?: LogAttributes,
  ): void {
    const resolved = resolveCallArguments(contextOrAttributes, attributes);
    this.display(
      "info",
      message,
      SeverityNumber.INFO,
      null,
      resolved.context,
      resolved.attributes,
    );
  }

  public warn(
    message: string,
    contextOrAttributes?: Span | LogAttributes,
    attributes?: LogAttributes,
  ): void {
    const resolved = resolveCallArguments(contextOrAttributes, attributes);
    this.display(
      "warn",
      message,
      SeverityNumber.WARN,
      null,
      resolved.context,
      resolved.attributes,
    );
  }

  public error(
    message: string,
    error?: unknown,
    contextOrAttributes?: Span | LogAttributes,
    attributes?: LogAttributes,
  ): void {
    let spanContext: Span | undefined;
    let callAttributes: LogAttributes | undefined;
    if (isSpanLike(contextOrAttributes)) {
      spanContext = contextOrAttributes;
    } else {
      if (contextOrAttributes !== undefined) {
        callAttributes = contextOrAttributes as LogAttributes;
      }
      if (isSpanLike(error)) {
        spanContext = error;
        error = undefined;
      }
    }
    if (attributes !== undefined) {
      callAttributes = mergeAttributes(callAttributes, attributes);
    }
    this.display(
      "error",
      message,
      SeverityNumber.ERROR,
      normalizeError(error),
      spanContext,
      callAttributes,
    );
  }

  private display(
    level: string,
    message: string,
    severityNumber = SeverityNumber.INFO,
    error?: Error | null,
    context?: Span,
    callAttributes?: LogAttributes,
  ): void {
    if (severityNumber < MIN_SEVERITY[this.standardLogger.getLogLevel()]) {
      return;
    }

    const userAttributes = mergeAttributes(this.attributes, callAttributes);
    const attributes: Attributes = { ...userAttributes };
    attributes["log.type"] = "custom";
    attributes["log.module"] = this.module;

    if (error) {
      attributes["exception.type"] = error.name;
      attributes["exception.message"] = error.message;
      if (error.stack !== undefined) {
        attributes["exception.stacktrace"] = error.stack;
      }
    }

    if (context) {
      const spanCtx = context.spanContext();
      attributes["span.id"] = spanCtx.spanId;
      attributes["trace.id"] = spanCtx.traceId;
    }

    const logger = this.standardLogger.getLogger();
    const consoleMode =
      this.consoleModeOverride ?? this.standardLogger.getConsoleMode();
    const mirrorToConsole =
      consoleMode === "always" || (consoleMode === "fallback" && !logger);
    if (mirrorToConsole) {
      writeToConsole(
        level,
        this.formatConsoleLine(level, message, error, context, userAttributes),
      );
    }
    if (!logger) {
      return;
    }
    logger.emit({
      severityNumber,
      severityText: level,
      body: `[${this.module}] ${message}`,
      attributes,
    });
  }

  private formatConsoleLine(
    level: string,
    message: string,
    error: Error | null | undefined,
    context?: Span,
    userAttributes?: LogAttributes,
  ): string {
    let line = `[${level}] [${this.module}] ${message}`;
    if (error) {
      line += ` — ${error.name}: ${error.message}`;
    }
    if (context) {
      const spanCtx = context.spanContext();
      line += ` trace.id=${spanCtx.traceId} span.id=${spanCtx.spanId}`;
    }
    if (userAttributes) {
      for (const [key, value] of Object.entries(userAttributes)) {
        line += ` ${key}=${formatAttributeValue(value as AttributeValue)}`;
      }
    }
    if (error?.stack !== undefined) {
      line += `\n${error.stack}`;
    }
    return line;
  }
}

function normalizeAttributes(attributes?: LogAttributes): Attributes {
  const normalized: Attributes = {};
  if (!attributes) {
    return normalized;
  }
  for (const [key, value] of Object.entries(attributes)) {
    if (
      value !== undefined &&
      value !== null &&
      !RESERVED_ATTRIBUTE_KEYS.has(key)
    ) {
      normalized[key] = value;
    }
  }
  return normalized;
}

function mergeAttributes(
  base?: LogAttributes,
  overrides?: LogAttributes,
): Attributes {
  return { ...normalizeAttributes(base), ...normalizeAttributes(overrides) };
}

function resolveCallArguments(
  contextOrAttributes?: Span | LogAttributes,
  attributes?: LogAttributes,
): { context?: Span; attributes: LogAttributes } {
  if (isSpanLike(contextOrAttributes)) {
    return {
      context: contextOrAttributes,
      attributes: normalizeAttributes(attributes),
    };
  }
  return {
    context: undefined,
    attributes: mergeAttributes(contextOrAttributes, attributes),
  };
}

function formatAttributeValue(value: AttributeValue): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function normalizeError(value: unknown): Error | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (value instanceof Error) {
    return value;
  }
  return new Error(serializeUnknown(value));
}

function serializeUnknown(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  try {
    const json = JSON.stringify(value);
    if (json !== undefined) {
      return json;
    }
  } catch {
    // Not serialisable; fall back to String below.
  }
  try {
    return String(value);
  } catch {
    return "Unknown error";
  }
}

function isSpanLike(value: unknown): value is Span {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { spanContext?: unknown }).spanContext === "function"
  );
}

function writeToConsole(level: string, line: string): void {
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else if (level === "debug" || level === "trace") {
    console.debug(line);
  } else {
    console.log(line);
  }
}
