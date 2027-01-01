import { logs, type Logger as OTelLogger } from "@opentelemetry/api";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import {
  BatchLogRecordProcessor,
  LoggerProvider,
} from "@opentelemetry/sdk-logs";
import type {
  ConfigOTelInterface,
  ConsoleLogMode,
  LogLevel,
} from "./models/ConfigOTelInterface";
import {
  createOTelResource,
  resolveResourceOptions,
} from "./utils/createResource";
import {
  normalizeConsoleLogMode,
  normalizeExportIntervalSeconds,
  normalizeLogLevel,
  normalizePositiveInteger,
  normalizeTimerMillis,
  validateServiceIdentity,
} from "./utils/configValidation";
import { ModuleLogger, type LogAttributes } from "./ModuleLogger";
import { buildCollectorExporterOptions } from "./utils/exporterConfig";
import { configureDiagnostics } from "./utils/diagnostics";
import { isOTelTestExportSuppressed } from "./utils/testMode";

import type { StandardLoggerInterface } from "./models/StandardLoggerInterface";

let globalLoggerProvider: LoggerProvider | undefined;

const ALREADY_REGISTERED_WARNING =
  "[otel-utils] A global logger provider is already registered; StandardLogger will not replace it. This instance still logs through its own provider, but logs.getLogger() keeps using the existing provider.";

export class StandardLogger implements StandardLoggerInterface {
  private logger?: OTelLogger;
  private loggerProvider?: LoggerProvider;
  private ownsGlobalProvider = false;
  private operationQueue: Promise<void> = Promise.resolve();
  private consoleMode: ConsoleLogMode = "always";
  private logLevel: LogLevel = "info";

  public initOTel(config: ConfigOTelInterface): Promise<void> {
    return this.enqueue(() => this.doInitOTel(config));
  }

  public shutdown(): Promise<void> {
    return this.enqueue(() => this.releaseProvider());
  }

  public forceFlush(): Promise<void> {
    return this.operationQueue.then(
      () => this.loggerProvider?.forceFlush() ?? Promise.resolve(),
    );
  }

  public getLogger(): OTelLogger | undefined {
    return this.logger;
  }

  public getConsoleMode(): ConsoleLogMode {
    return this.consoleMode;
  }

  public getLogLevel(): LogLevel {
    return this.logLevel;
  }

  public createModuleLogger(
    moduleName: string,
    attributes?: LogAttributes,
  ): ModuleLogger {
    return new ModuleLogger(moduleName, this, { attributes });
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const result = this.operationQueue.then(operation, operation);
    this.operationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async doInitOTel(config: ConfigOTelInterface): Promise<void> {
    // Prepare then commit: normalise and validate everything, and build the
    // new provider, before touching instance state. A throw anywhere above or
    // below the commit point leaves the previous configuration untouched.
    const { SERVICE_ID: serviceName, VERSION: serviceVersion } =
      validateServiceIdentity(config);
    const resource = createOTelResource(
      serviceName,
      serviceVersion,
      resolveResourceOptions(config),
    );
    const consoleMode = normalizeConsoleLogMode(
      config.OPENTELEMETRY_CONSOLE_LOG_MODE,
    );
    const logLevel = normalizeLogLevel(config.OPENTELEMETRY_LOG_LEVEL);
    const exporterOptions =
      config.OPENTELEMETRY_COLLECTOR_HTTP_LOGS && !isOTelTestExportSuppressed()
        ? buildCollectorExporterOptions(
            config.OPENTELEMETRY_COLLECTOR_HTTP_LOGS,
            config,
            "OPENTELEMETRY_COLLECTOR_HTTP_LOGS",
          )
        : undefined;

    let nextProvider: LoggerProvider | undefined;
    if (exporterOptions) {
      const exporter = new OTLPLogExporter(exporterOptions);
      nextProvider = new LoggerProvider({
        processors: [
          new BatchLogRecordProcessor({
            exporter,
            maxQueueSize: normalizePositiveInteger(
              config.OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_MAX_QUEUE_SIZE,
              2048,
            ),
            maxExportBatchSize: normalizePositiveInteger(
              config.OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_MAX_BATCH_SIZE,
              512,
            ),
            exportTimeoutMillis: normalizeTimerMillis(
              config.OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_TIMEOUT_MILLIS,
              30000,
            ),
            scheduledDelayMillis:
              normalizeExportIntervalSeconds(
                config.OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_INTERVAL_SECONDS,
                60,
              ) * 1000,
          }),
        ],
        resource,
      });
    }

    // Commit point: the new configuration has been fully validated.
    try {
      if (this.loggerProvider) {
        await this.releaseProvider();
      }
      configureDiagnostics(config);
      this.consoleMode = consoleMode;
      this.logLevel = logLevel;
      if (!nextProvider) {
        return;
      }
      this.loggerProvider = nextProvider;
      this.logger = nextProvider.getLogger(`${serviceName}:${serviceVersion}`);
      this.registerGlobalProvider();
    } catch (error) {
      if (nextProvider) {
        if (this.loggerProvider === nextProvider) {
          this.loggerProvider = undefined;
          this.logger = undefined;
        }
        await nextProvider.shutdown().catch(() => undefined);
      }
      throw error;
    }
  }

  private registerGlobalProvider(): void {
    if (globalLoggerProvider) {
      if (globalLoggerProvider === logs.getLoggerProvider()) {
        console.warn(ALREADY_REGISTERED_WARNING);
        return;
      }
      // The previous provider is no longer registered (disabled elsewhere).
      globalLoggerProvider = undefined;
    }
    if (
      this.loggerProvider &&
      logs.setGlobalLoggerProvider(this.loggerProvider)
    ) {
      globalLoggerProvider = this.loggerProvider;
      this.ownsGlobalProvider = true;
    } else {
      console.warn(ALREADY_REGISTERED_WARNING);
    }
  }

  private async releaseProvider(): Promise<void> {
    const provider = this.loggerProvider;
    const ownedGlobalProvider = this.ownsGlobalProvider;
    this.logger = undefined;
    this.loggerProvider = undefined;
    this.ownsGlobalProvider = false;
    if (!provider) {
      return;
    }
    try {
      await provider.shutdown();
    } finally {
      if (ownedGlobalProvider && logs.getLoggerProvider() === provider) {
        logs.disable();
      }
      if (globalLoggerProvider === provider) {
        globalLoggerProvider = undefined;
      }
    }
  }
}
