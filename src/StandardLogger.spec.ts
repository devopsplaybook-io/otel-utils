import { logs, SeverityNumber } from "@opentelemetry/api";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { LoggerProvider } from "@opentelemetry/sdk-logs";
import {
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  ATTR_SERVICE_INSTANCE_ID,
} from "@opentelemetry/semantic-conventions";
import type { ConsoleLogMode, LogLevel } from "./models/ConfigOTelInterface";
import { ConfigOTelInterface } from "./models/ConfigOTelInterface";
import { StandardLogger } from "./StandardLogger";

jest.mock("@opentelemetry/sdk-logs", () => {
  const actual = jest.requireActual<typeof import("@opentelemetry/sdk-logs")>(
    "@opentelemetry/sdk-logs",
  );
  const batchProcessorOptions: unknown[] = [];
  class RecordingBatchLogRecordProcessor
    extends actual.BatchLogRecordProcessor
  {
    constructor(
      options: ConstructorParameters<typeof actual.BatchLogRecordProcessor>[0],
    ) {
      super(options);
      batchProcessorOptions.push(options);
    }
  }
  const loggerProviderOptions: unknown[] = [];
  class RecordingLoggerProvider extends actual.LoggerProvider {
    constructor(
      options: ConstructorParameters<typeof actual.LoggerProvider>[0],
    ) {
      super(options);
      loggerProviderOptions.push(options);
    }
  }
  return {
    ...actual,
    BatchLogRecordProcessor: RecordingBatchLogRecordProcessor,
    LoggerProvider: RecordingLoggerProvider,
    __batchProcessorOptions: batchProcessorOptions,
    __loggerProviderOptions: loggerProviderOptions,
  };
});

interface SdkLogsMock {
  __batchProcessorOptions: unknown[];
  __loggerProviderOptions: unknown[];
}

function batchProcessorOptions(): unknown[] {
  return (jest.requireMock("@opentelemetry/sdk-logs") as SdkLogsMock)
    .__batchProcessorOptions;
}

function loggerProviderOptions(): unknown[] {
  return (jest.requireMock("@opentelemetry/sdk-logs") as SdkLogsMock)
    .__loggerProviderOptions;
}

interface RecordedLoggerProviderOptions {
  resource: { attributes: Record<string, unknown> };
}

function lastProviderResource(): Record<string, unknown> {
  const options = loggerProviderOptions();
  return (options[options.length - 1] as RecordedLoggerProviderOptions).resource
    .attributes;
}

jest.mock("@opentelemetry/exporter-logs-otlp-http", () => {
  const { ExportResultCode } = jest.requireActual<
    typeof import("@opentelemetry/core")
  >("@opentelemetry/core");
  return {
    OTLPLogExporter: jest.fn().mockImplementation(function () {
      const exportedRecords: { body?: unknown }[] = [];
      return {
        export: (
          records: { body?: unknown }[],
          resultCallback: (result: { code: number }) => void,
        ) => {
          exportedRecords.push(...records);
          resultCallback({ code: ExportResultCode.SUCCESS });
        },
        forceFlush: jest.fn().mockResolvedValue(undefined),
        shutdown: jest.fn().mockResolvedValue(undefined),
        getExportedRecords: () => exportedRecords,
      };
    }),
  };
});

interface MockLogExporter {
  forceFlush: jest.Mock;
  shutdown: jest.Mock;
  getExportedRecords: () => { body?: unknown }[];
}

const mockExporterConstructor = OTLPLogExporter as unknown as jest.Mock;

function exporterAt(index: number): MockLogExporter {
  return mockExporterConstructor.mock.results[index].value as MockLogExporter;
}

function lastExporter(): MockLogExporter {
  return exporterAt(mockExporterConstructor.mock.results.length - 1);
}

function exportedBodies(exporter: MockLogExporter): unknown[] {
  return exporter.getExportedRecords().map((record) => record.body);
}

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function collectorConfig(logsUrl: string): ConfigOTelInterface {
  return {
    SERVICE_ID: "log-service",
    VERSION: "1.0.0",
    OPENTELEMETRY_COLLECTOR_HTTP_LOGS: logsUrl,
  };
}

describe("StandardLogger", () => {
  const createdLoggers: StandardLogger[] = [];
  let warnSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;
  let debugSpy: jest.SpyInstance;

  function makeLogger(): StandardLogger {
    const logger = new StandardLogger();
    createdLoggers.push(logger);
    return logger;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    batchProcessorOptions().length = 0;
    loggerProviderOptions().length = 0;
    logs.disable();
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    debugSpy = jest.spyOn(console, "debug").mockImplementation(() => {});
  });

  afterEach(async () => {
    for (const logger of createdLoggers.splice(0)) {
      await logger.shutdown();
    }
    logs.disable();
    warnSpy.mockRestore();
    logSpy.mockRestore();
    debugSpy.mockRestore();
  });

  describe("test-mode export guard", () => {
    let originalNodeEnv: string | undefined;

    beforeEach(() => {
      originalNodeEnv = process.env.NODE_ENV;
    });

    afterEach(() => {
      if (originalNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = originalNodeEnv;
      }
    });

    it("suppresses the exporter, processor and logger provider in test mode without opt-in", async () => {
      process.env.NODE_ENV = "test";
      delete process.env.OPENTELEMETRY_TEST_EXPORT;

      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector/v1/logs"));

      expect(mockExporterConstructor).not.toHaveBeenCalled();
      expect(batchProcessorOptions()).toHaveLength(0);
      expect(loggerProviderOptions()).toHaveLength(0);
      expect(logger.getLogger()).toBeUndefined();
      logger.createModuleLogger("billing").info("local-log");
      expect(logSpy).toHaveBeenCalledWith("[info] [billing] local-log");
      await expect(logger.forceFlush()).resolves.toBeUndefined();
      await expect(logger.shutdown()).resolves.toBeUndefined();
    });

    it("exports in test mode when OPENTELEMETRY_TEST_EXPORT is true", async () => {
      process.env.NODE_ENV = "test";
      process.env.OPENTELEMETRY_TEST_EXPORT = "true";

      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector/v1/logs"));

      expect(mockExporterConstructor).toHaveBeenCalledTimes(1);
      expect(batchProcessorOptions()).toHaveLength(1);
      expect(logger.getLogger()).toBeDefined();
    });

    it.each(["production", "development"])(
      "exports in %s without opt-in",
      async (nodeEnv) => {
        process.env.NODE_ENV = nodeEnv;
        delete process.env.OPENTELEMETRY_TEST_EXPORT;

        const logger = makeLogger();
        await logger.initOTel(collectorConfig("http://collector/v1/logs"));

        expect(mockExporterConstructor).toHaveBeenCalledTimes(1);
        expect(batchProcessorOptions()).toHaveLength(1);
      },
    );
  });

  it("builds the log exporter with the collector URL and no auth header", async () => {
    const logger = makeLogger();
    await logger.initOTel(collectorConfig("http://collector:4318/v1/logs"));

    expect(mockExporterConstructor).toHaveBeenCalledTimes(1);
    expect(mockExporterConstructor.mock.calls[0][0]).toEqual({
      url: "http://collector:4318/v1/logs",
      headers: {},
      timeoutMillis: 10000,
      compression: "none",
    });
    await logger.shutdown();
  });

  it("adds the Authorization header when configured", async () => {
    const logger = makeLogger();
    await logger.initOTel({
      ...collectorConfig("http://collector:4318/v1/logs"),
      OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "secret",
    });

    expect(mockExporterConstructor.mock.calls[0][0]).toEqual({
      url: "http://collector:4318/v1/logs",
      headers: { Authorization: "Bearer secret" },
      timeoutMillis: 10000,
      compression: "none",
    });
    await logger.shutdown();
  });

  it("registers the provider as the global logger provider", async () => {
    const logger = makeLogger();
    await logger.initOTel(collectorConfig("http://collector:4318/v1/logs"));

    expect(logs.getLoggerProvider()).toBeInstanceOf(LoggerProvider);
    await logger.shutdown();
  });

  it("flushes OTel logs and module logger records on shutdown", async () => {
    const logger = makeLogger();
    await logger.initOTel({
      ...collectorConfig("http://collector:4318/v1/logs"),
      OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_INTERVAL_SECONDS: 5,
    });

    logs.getLogger("external-lib").emit({
      body: "from-global",
      severityNumber: SeverityNumber.INFO,
    });
    logger.createModuleLogger("billing").info("hello");
    expect(logger.getLogger()).toBeDefined();

    await logger.shutdown();

    expect(exportedBodies(lastExporter())).toEqual(
      expect.arrayContaining(["from-global", "[billing] hello"]),
    );
    expect(lastExporter().shutdown).toHaveBeenCalled();
  });

  it("does not register a global provider without a logs endpoint", async () => {
    const logger = makeLogger();
    await logger.initOTel({ SERVICE_ID: "log-service", VERSION: "1.0.0" });

    expect(logger.getLogger()).toBeUndefined();
    expect(mockExporterConstructor).not.toHaveBeenCalled();
    expect(logs.getLoggerProvider()).not.toBeInstanceOf(LoggerProvider);
    await expect(logger.shutdown()).resolves.toBeUndefined();
  });

  it("routes each instance to its own exporter and warns on the second registration", async () => {
    const first = makeLogger();
    const second = makeLogger();
    await first.initOTel(collectorConfig("http://collector-1/v1/logs"));
    await second.initOTel(collectorConfig("http://collector-2/v1/logs"));

    first.createModuleLogger("first").info("from-first");
    second.createModuleLogger("second").info("from-second");
    logs.getLogger("external-lib").emit({
      body: "from-global",
      severityNumber: SeverityNumber.INFO,
    });

    await first.shutdown();
    await second.shutdown();

    expect(exportedBodies(exporterAt(0))).toEqual(
      expect.arrayContaining(["[first] from-first", "from-global"]),
    );
    expect(exportedBodies(exporterAt(1))).toEqual(["[second] from-second"]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("A global logger provider is already registered"),
    );
  });

  it("re-registers after the global logger provider was disabled externally", async () => {
    const first = makeLogger();
    await first.initOTel(collectorConfig("http://collector-1/v1/logs"));
    logs.disable();

    const second = makeLogger();
    await second.initOTel(collectorConfig("http://collector-2/v1/logs"));

    logs.getLogger("external-lib").emit({
      body: "from-global",
      severityNumber: SeverityNumber.INFO,
    });
    await second.shutdown();

    expect(exportedBodies(exporterAt(1))).toContain("from-global");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("warns and keeps an externally registered global logger provider", async () => {
    const external = new LoggerProvider();
    expect(logs.setGlobalLoggerProvider(external)).toBe(true);

    const logger = makeLogger();
    await logger.initOTel(collectorConfig("http://collector-1/v1/logs"));

    expect(logs.getLoggerProvider()).toBe(external);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("A global logger provider is already registered"),
    );
  });

  it("re-initialisation flushes the previous provider and keeps records", async () => {
    const logger = makeLogger();
    await logger.initOTel(collectorConfig("http://collector-1/v1/logs"));
    logger.createModuleLogger("billing").info("before-reinit");

    await logger.initOTel(collectorConfig("http://collector-2/v1/logs"));

    expect(exportedBodies(exporterAt(0))).toContain("[billing] before-reinit");
    expect(logs.getLoggerProvider()).toBeInstanceOf(LoggerProvider);

    logs.getLogger("external-lib").emit({
      body: "after-reinit",
      severityNumber: SeverityNumber.INFO,
    });
    logger.createModuleLogger("billing").info("after-reinit-module");
    await logger.shutdown();

    expect(exportedBodies(exporterAt(1))).toEqual(
      expect.arrayContaining(["after-reinit", "[billing] after-reinit-module"]),
    );
  });

  it("can re-initialise after shutdown", async () => {
    const logger = makeLogger();
    await logger.initOTel(collectorConfig("http://collector/v1/logs"));
    await logger.shutdown();

    expect(logger.getLogger()).toBeUndefined();
    expect(logs.getLoggerProvider()).not.toBeInstanceOf(LoggerProvider);

    await logger.initOTel(collectorConfig("http://collector/v1/logs"));
    expect(logger.getLogger()).toBeDefined();
    expect(logs.getLoggerProvider()).toBeInstanceOf(LoggerProvider);

    logs.getLogger("external-lib").emit({
      body: "after-restart",
      severityNumber: SeverityNumber.INFO,
    });
    await logger.shutdown();

    expect(exportedBodies(exporterAt(1))).toContain("after-restart");
  });

  it("shuts down idempotently and leaves the global API on Noop", async () => {
    const logger = makeLogger();
    await logger.initOTel(collectorConfig("http://collector/v1/logs"));
    logger.createModuleLogger("billing").info("recorded");

    await logger.shutdown();
    await logger.shutdown();

    expect(exporterAt(0).shutdown).toHaveBeenCalledTimes(1);
    expect(exportedBodies(exporterAt(0))).toContain("[billing] recorded");
    expect(logger.getLogger()).toBeUndefined();
    expect(logs.getLoggerProvider()).not.toBeInstanceOf(LoggerProvider);
    expect(() =>
      logs.getLogger("external-lib").emit({ body: "dropped" }),
    ).not.toThrow();
  });

  describe("batch processor tunables", () => {
    it("passes the documented defaults to BatchLogRecordProcessor", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector/v1/logs"));

      expect(batchProcessorOptions()).toHaveLength(1);
      expect(batchProcessorOptions()[0]).toEqual({
        exporter: expect.anything(),
        maxQueueSize: 2048,
        maxExportBatchSize: 512,
        exportTimeoutMillis: 30000,
        scheduledDelayMillis: 60000,
      });
      await logger.shutdown();
    });

    it("passes configured batch values to BatchLogRecordProcessor", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_INTERVAL_SECONDS: 5,
        OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_MAX_QUEUE_SIZE: 4096,
        OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_MAX_BATCH_SIZE: 1024,
        OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_TIMEOUT_MILLIS: 15000,
      });

      expect(batchProcessorOptions()[0]).toEqual({
        exporter: expect.anything(),
        maxQueueSize: 4096,
        maxExportBatchSize: 1024,
        exportTimeoutMillis: 15000,
        scheduledDelayMillis: 5000,
      });
      await logger.shutdown();
    });

    it("falls back to the documented defaults for invalid batch values", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_MAX_QUEUE_SIZE: 0,
        OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_MAX_BATCH_SIZE: -1,
        OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_TIMEOUT_MILLIS: 1.5,
      });

      expect(batchProcessorOptions()[0]).toEqual({
        exporter: expect.anything(),
        maxQueueSize: 2048,
        maxExportBatchSize: 512,
        exportTimeoutMillis: 30000,
        scheduledDelayMillis: 60000,
      });
      await logger.shutdown();
    });

    it("accepts numeric strings for batch values", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_INTERVAL_SECONDS: "5",
        OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_MAX_QUEUE_SIZE: "4096",
        OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_MAX_BATCH_SIZE: "1024",
        OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_TIMEOUT_MILLIS: "15000",
      });

      expect(batchProcessorOptions()[0]).toEqual({
        exporter: expect.anything(),
        maxQueueSize: 4096,
        maxExportBatchSize: 1024,
        exportTimeoutMillis: 15000,
        scheduledDelayMillis: 5000,
      });
      await logger.shutdown();
    });

    it.each([0, -5, 0.5])(
      "clamps the log export interval of %p seconds to one second",
      async (interval) => {
        const logger = makeLogger();
        await logger.initOTel({
          ...collectorConfig("http://collector/v1/logs"),
          OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_INTERVAL_SECONDS: interval,
        });

        expect(
          (batchProcessorOptions()[0] as { scheduledDelayMillis: number })
            .scheduledDelayMillis,
        ).toBe(1000);
        await logger.shutdown();
      },
    );

    it.each([2_147_484, 1e12, "2147484"])(
      "clamps the log export interval of %p seconds to the timer cap",
      async (interval) => {
        const logger = makeLogger();
        await logger.initOTel({
          ...collectorConfig("http://collector/v1/logs"),
          OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_INTERVAL_SECONDS: interval,
        });

        expect(
          (batchProcessorOptions()[0] as { scheduledDelayMillis: number })
            .scheduledDelayMillis,
        ).toBe(2_147_483_000);
        await logger.shutdown();
      },
    );

    it.each([2_147_483_648, 1e15, "2147483648"])(
      "clamps the log export timeout of %p ms to the timer cap",
      async (timeout) => {
        const logger = makeLogger();
        await logger.initOTel({
          ...collectorConfig("http://collector/v1/logs"),
          OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_TIMEOUT_MILLIS: timeout,
        });

        expect(
          (batchProcessorOptions()[0] as { exportTimeoutMillis: number })
            .exportTimeoutMillis,
        ).toBe(2_147_483_647);
        await logger.shutdown();
      },
    );

    it("falls back to the default delay for a NaN interval", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_INTERVAL_SECONDS: NaN,
      });

      expect(
        (batchProcessorOptions()[0] as { scheduledDelayMillis: number })
          .scheduledDelayMillis,
      ).toBe(60000);
      await logger.shutdown();
    });
  });

  describe("exporter HTTP options", () => {
    it("forwards headers, request timeout and gzip compression", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("https://collector/v1/logs"),
        OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
          "X-Tenant": "acme",
          authorization: "Basic abc",
        },
        OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "secret",
        OPENTELEMETRY_COLLECTOR_HTTP_TIMEOUT_MILLIS: 5000,
        OPENTELEMETRY_COLLECTOR_HTTP_COMPRESSION: "gzip",
      });

      expect(mockExporterConstructor).toHaveBeenCalledWith({
        url: "https://collector/v1/logs",
        headers: { "X-Tenant": "acme", Authorization: "Bearer secret" },
        timeoutMillis: 5000,
        compression: "gzip",
      });
      await logger.shutdown();
    });

    it("warns exactly once when a bearer token is sent over plain HTTP", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "secret",
      });

      expect(warnSpy).toHaveBeenCalledTimes(1);
      const message = warnSpy.mock.calls[0][0] as string;
      expect(message).toContain("plain HTTP");
      expect(message).not.toContain("secret");
      await logger.shutdown();
    });

    it("does not warn for https with a bearer token", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("https://collector/v1/logs"),
        OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "secret",
      });

      expect(warnSpy).not.toHaveBeenCalled();
      await logger.shutdown();
    });

    it("warns once without printing a generic Authorization header over plain HTTP", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
          Authorization: "Bearer generic-secret",
        },
      });

      expect(warnSpy).toHaveBeenCalledTimes(1);
      const message = warnSpy.mock.calls[0][0] as string;
      expect(message).toContain("plain HTTP");
      expect(message).not.toContain("generic-secret");
      await logger.shutdown();
    });
  });

  describe("exporter validation", () => {
    it("rejects a malformed logs URL without creating an exporter", async () => {
      const logger = makeLogger();

      await expect(
        logger.initOTel(collectorConfig("ftp://collector/v1/logs")),
      ).rejects.toThrow(
        "[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_LOGS must be a valid http(s) URL",
      );

      expect(mockExporterConstructor).not.toHaveBeenCalled();
      expect(logger.getLogger()).toBeUndefined();
      await expect(logger.shutdown()).resolves.toBeUndefined();
    });

    it("rejects invalid headers without creating an exporter", async () => {
      const logger = makeLogger();

      await expect(
        logger.initOTel({
          ...collectorConfig("https://collector/v1/logs"),
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
            "X-Tenant": 42 as unknown as string,
          },
        }),
      ).rejects.toThrow(
        '[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_HEADERS["X-Tenant"] must be a string',
      );

      expect(mockExporterConstructor).not.toHaveBeenCalled();
      await expect(logger.shutdown()).resolves.toBeUndefined();
    });

    it("rejects invalid header names and values at initialization naming the field", async () => {
      const logger = makeLogger();

      await expect(
        logger.initOTel({
          ...collectorConfig("https://collector/v1/logs"),
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: { "X Foo": "value" },
        }),
      ).rejects.toThrow(
        '[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_HEADERS header name "X Foo" must be a valid HTTP header name (RFC 7230 token)',
      );
      await expect(
        logger.initOTel({
          ...collectorConfig("https://collector/v1/logs"),
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: { "X-Tenant": "emoji 😀" },
        }),
      ).rejects.toThrow(
        '[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_HEADERS["X-Tenant"] must contain only ISO-8859-1 characters allowed in an HTTP header value',
      );

      expect(mockExporterConstructor).not.toHaveBeenCalled();
      expect(logger.getLogger()).toBeUndefined();
      await expect(logger.shutdown()).resolves.toBeUndefined();
    });

    it("keeps the previous provider, console mode and log level when a re-initialisation is invalid", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("https://collector-1/v1/logs"));
      logger.createModuleLogger("billing").info("before-invalid-reinit");
      expect(logger.getConsoleMode()).toBe("always");
      expect(logger.getLogLevel()).toBe("info");

      await expect(
        logger.initOTel({
          ...collectorConfig("ftp://collector-2/v1/logs"),
          OPENTELEMETRY_CONSOLE_LOG_MODE: "never",
          OPENTELEMETRY_LOG_LEVEL: "debug",
        }),
      ).rejects.toThrow(
        "[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_LOGS must be a valid http(s) URL",
      );

      expect(logger.getConsoleMode()).toBe("always");
      expect(logger.getLogLevel()).toBe("info");
      expect(logger.getLogger()).toBeDefined();
      logger.createModuleLogger("billing").info("after-invalid-reinit");
      await logger.shutdown();

      expect(mockExporterConstructor).toHaveBeenCalledTimes(1);
      expect(exportedBodies(exporterAt(0))).toEqual(
        expect.arrayContaining([
          "[billing] before-invalid-reinit",
          "[billing] after-invalid-reinit",
        ]),
      );
    });

    it("applies the new console mode and log level on a successful re-initialisation", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("https://collector-1/v1/logs"),
        OPENTELEMETRY_CONSOLE_LOG_MODE: "always",
        OPENTELEMETRY_LOG_LEVEL: "info",
      });

      await logger.initOTel({
        ...collectorConfig("https://collector-2/v1/logs"),
        OPENTELEMETRY_CONSOLE_LOG_MODE: "never",
        OPENTELEMETRY_LOG_LEVEL: "debug",
      });

      expect(logger.getConsoleMode()).toBe("never");
      expect(logger.getLogLevel()).toBe("debug");
      expect(loggerProviderOptions()).toHaveLength(2);
      await logger.shutdown();
    });

    it("rejects header values containing CR/LF without creating an exporter", async () => {
      const logger = makeLogger();

      await expect(
        logger.initOTel({
          ...collectorConfig("https://collector/v1/logs"),
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: { "X-Tenant": "bad\r\nvalue" },
        }),
      ).rejects.toThrow(
        '[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_HEADERS["X-Tenant"] must not contain CR/LF or other control characters',
      );

      expect(mockExporterConstructor).not.toHaveBeenCalled();
      expect(logger.getLogger()).toBeUndefined();
      await expect(logger.shutdown()).resolves.toBeUndefined();
    });
  });

  describe("resource identity", () => {
    it("adds the instance, environment and custom attributes to the logger resource", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        SERVICE_INSTANCE_ID: "pod-7",
        DEPLOYMENT_ENVIRONMENT_NAME: "production",
        OPENTELEMETRY_RESOURCE_ATTRIBUTES: {
          "deployment.tier": "web",
          replicas: 2,
          canary: true,
        },
      });

      const attributes = lastProviderResource();
      expect(attributes[ATTR_SERVICE_INSTANCE_ID]).toBe("pod-7");
      expect(attributes[ATTR_DEPLOYMENT_ENVIRONMENT_NAME]).toBe("production");
      expect(attributes["deployment.tier"]).toBe("web");
      expect(attributes.replicas).toBe(2);
      expect(attributes.canary).toBe(true);
      await logger.shutdown();
    });

    it("keeps the default resource attributes when the new fields are unset", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector/v1/logs"));

      const attributes = lastProviderResource();
      expect(attributes["service.name"]).toBe("log-service");
      expect(attributes[ATTR_SERVICE_INSTANCE_ID]).toBeUndefined();
      expect(attributes[ATTR_DEPLOYMENT_ENVIRONMENT_NAME]).toBeUndefined();
      await logger.shutdown();
    });

    it("trims padded SERVICE_ID and VERSION in the resource", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        SERVICE_ID: " billing ",
        VERSION: " 2.0.0 ",
        OPENTELEMETRY_COLLECTOR_HTTP_LOGS: "http://collector/v1/logs",
      });

      const attributes = lastProviderResource();
      expect(attributes["service.name"]).toBe("billing");
      expect(attributes["service.version"]).toBe("2.0.0");
      await logger.shutdown();
    });

    it("rebuilds the provider with the new resource on re-initialisation", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector-1/v1/logs"));
      expect(lastProviderResource()[ATTR_SERVICE_INSTANCE_ID]).toBeUndefined();

      await logger.initOTel({
        ...collectorConfig("http://collector-2/v1/logs"),
        SERVICE_INSTANCE_ID: "pod-9",
      });

      expect(loggerProviderOptions()).toHaveLength(2);
      expect(lastProviderResource()[ATTR_SERVICE_INSTANCE_ID]).toBe("pod-9");
      await logger.shutdown();
    });

    it("keeps the previous provider when the resource configuration is invalid", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector-1/v1/logs"));

      await expect(
        logger.initOTel({
          ...collectorConfig("http://collector-2/v1/logs"),
          OPENTELEMETRY_RESOURCE_ATTRIBUTES: {
            region: {} as unknown as string,
          },
        }),
      ).rejects.toThrow(
        '[otel-utils] OPENTELEMETRY_RESOURCE_ATTRIBUTES["region"] must be a string, number or boolean',
      );

      expect(loggerProviderOptions()).toHaveLength(1);
      expect(logger.getLogger()).toBeDefined();
      await logger.shutdown();
    });
  });

  describe("service identity validation", () => {
    it("rejects an empty SERVICE_ID without creating an exporter", async () => {
      const logger = makeLogger();

      await expect(
        logger.initOTel({
          SERVICE_ID: "   ",
          VERSION: "1.0.0",
          OPENTELEMETRY_COLLECTOR_HTTP_LOGS: "http://collector/v1/logs",
        }),
      ).rejects.toThrow("[otel-utils] SERVICE_ID must be a non-empty string");

      expect(mockExporterConstructor).not.toHaveBeenCalled();
      expect(logger.getLogger()).toBeUndefined();
      await expect(logger.shutdown()).resolves.toBeUndefined();
    });

    it("rejects an empty VERSION without creating an exporter", async () => {
      const logger = makeLogger();

      await expect(
        logger.initOTel({
          SERVICE_ID: "log-service",
          VERSION: "",
          OPENTELEMETRY_COLLECTOR_HTTP_LOGS: "http://collector/v1/logs",
        }),
      ).rejects.toThrow("[otel-utils] VERSION must be a non-empty string");

      expect(mockExporterConstructor).not.toHaveBeenCalled();
      await expect(logger.shutdown()).resolves.toBeUndefined();
    });

    it("keeps the previous provider when a re-initialisation is invalid", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector-1/v1/logs"));
      logger.createModuleLogger("billing").info("before-invalid-reinit");

      await expect(
        logger.initOTel({
          SERVICE_ID: "",
          VERSION: "1.0.0",
          OPENTELEMETRY_COLLECTOR_HTTP_LOGS: "http://collector-2/v1/logs",
        }),
      ).rejects.toThrow("[otel-utils] SERVICE_ID must be a non-empty string");

      expect(logger.getLogger()).toBeDefined();
      expect(logs.getLoggerProvider()).toBeInstanceOf(LoggerProvider);
      logger.createModuleLogger("billing").info("after-invalid-reinit");
      await logger.shutdown();

      expect(mockExporterConstructor).toHaveBeenCalledTimes(1);
      expect(exportedBodies(exporterAt(0))).toEqual(
        expect.arrayContaining([
          "[billing] before-invalid-reinit",
          "[billing] after-invalid-reinit",
        ]),
      );
    });
  });

  describe("lifecycle queue", () => {
    it("registers the new provider when an init is queued behind an in-flight shutdown", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector-1/v1/logs"));
      const firstProvider = logs.getLoggerProvider();
      const gate = deferred();
      exporterAt(0).shutdown.mockImplementation(() => gate.promise);

      const shutdownPromise = logger.shutdown();
      const reinitPromise = logger.initOTel(
        collectorConfig("http://collector-2/v1/logs"),
      );

      gate.resolve();
      await Promise.all([shutdownPromise, reinitPromise]);

      expect(logs.getLoggerProvider()).toBeInstanceOf(LoggerProvider);
      expect(logs.getLoggerProvider()).not.toBe(firstProvider);
      expect(logger.getLogger()).toBeDefined();
      await logger.shutdown();
    });

    it("shuts down the new provider when releasing the previous one fails", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector-1/v1/logs"));
      const firstProvider = logs.getLoggerProvider() as LoggerProvider;
      const firstShutdown = jest
        .spyOn(firstProvider, "shutdown")
        .mockRejectedValueOnce(new Error("previous shutdown failed"));

      try {
        await expect(
          logger.initOTel(collectorConfig("http://collector-2/v1/logs")),
        ).rejects.toThrow("previous shutdown failed");
      } finally {
        firstShutdown.mockRestore();
      }

      expect(logger.getLogger()).toBeUndefined();
      expect(logs.getLoggerProvider()).not.toBeInstanceOf(LoggerProvider);
      expect(exporterAt(1).shutdown).toHaveBeenCalledTimes(1);

      await expect(logger.shutdown()).resolves.toBeUndefined();
      expect(exporterAt(1).shutdown).toHaveBeenCalledTimes(1);

      await logger.initOTel(collectorConfig("http://collector-3/v1/logs"));
      expect(logger.getLogger()).toBeDefined();
      expect(logs.getLoggerProvider()).toBeInstanceOf(LoggerProvider);
      logs.getLogger("external").emit({
        body: "after-commit-failure",
        severityNumber: SeverityNumber.INFO,
      });
      await logger.shutdown();

      expect(exportedBodies(exporterAt(2))).toContain("after-commit-failure");
    });

    it("clears global state and allows re-registration when provider shutdown fails", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector-1/v1/logs"));
      const firstProvider = logs.getLoggerProvider() as LoggerProvider;
      const firstShutdown = jest
        .spyOn(firstProvider, "shutdown")
        .mockRejectedValueOnce(new Error("logger shutdown failed"));
      try {
        await expect(logger.shutdown()).rejects.toThrow(
          "logger shutdown failed",
        );
      } finally {
        firstShutdown.mockRestore();
      }

      expect(logger.getLogger()).toBeUndefined();
      expect(logs.getLoggerProvider()).not.toBeInstanceOf(LoggerProvider);

      const second = makeLogger();
      await second.initOTel(collectorConfig("http://collector-2/v1/logs"));
      expect(logs.getLoggerProvider()).toBeInstanceOf(LoggerProvider);
      expect(warnSpy).not.toHaveBeenCalled();
      logs.getLogger("external").emit({
        body: "after-failed-shutdown",
        severityNumber: SeverityNumber.INFO,
      });
      await second.shutdown();

      expect(exportedBodies(exporterAt(1))).toContain("after-failed-shutdown");
    });

    it("shuts the provider of an init queued behind a slow shutdown", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector-1/v1/logs"));
      const gate = deferred();
      exporterAt(0).shutdown.mockImplementation(() => gate.promise);

      const reinitPromise = logger.initOTel(
        collectorConfig("http://collector-2/v1/logs"),
      );
      const shutdownPromise = logger.shutdown();

      gate.resolve();
      await Promise.all([reinitPromise, shutdownPromise]);

      expect(logger.getLogger()).toBeUndefined();
      expect(logs.getLoggerProvider()).not.toBeInstanceOf(LoggerProvider);
      expect(exporterAt(1).shutdown).toHaveBeenCalledTimes(1);

      await expect(logger.shutdown()).resolves.toBeUndefined();
      expect(exporterAt(1).shutdown).toHaveBeenCalledTimes(1);
    });
  });

  describe("forceFlush", () => {
    it("flushes buffered records without shutting the provider down", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_INTERVAL_SECONDS: 5,
      });
      logger.createModuleLogger("billing").info("flushed");

      await logger.forceFlush();

      expect(exportedBodies(exporterAt(0))).toContain("[billing] flushed");
      expect(exporterAt(0).shutdown).not.toHaveBeenCalled();
      expect(logger.getLogger()).toBeDefined();
      await logger.shutdown();
    });

    it("resolves without a provider", async () => {
      const logger = makeLogger();

      await expect(logger.forceFlush()).resolves.toBeUndefined();
      expect(mockExporterConstructor).not.toHaveBeenCalled();
    });

    it("waits for shutdown and never touches the provider when called right after shutdown", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector/v1/logs"));
      const exporter = exporterAt(0);
      const providerFlush = jest
        .spyOn(LoggerProvider.prototype, "forceFlush")
        .mockRejectedValue(new Error("provider is shut down"));
      try {
        const shutdownPromise = logger.shutdown();
        const flushPromise = logger.forceFlush();

        await expect(flushPromise).resolves.toBeUndefined();
        await shutdownPromise;

        expect(providerFlush).not.toHaveBeenCalled();
        expect(exporter.shutdown).toHaveBeenCalledTimes(1);
      } finally {
        providerFlush.mockRestore();
      }
    });

    it("stays pending during a blocked shutdown and resolves as a no-op afterwards", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector/v1/logs"));
      const gate = deferred();
      exporterAt(0).shutdown.mockImplementation(() => gate.promise);
      const providerFlush = jest
        .spyOn(LoggerProvider.prototype, "forceFlush")
        .mockRejectedValue(new Error("provider is shut down"));
      try {
        const shutdownPromise = logger.shutdown();
        const flushPromise = logger.forceFlush();
        const settled = jest.fn();
        void flushPromise.then(settled);

        await new Promise((resolve) => setImmediate(resolve));
        expect(settled).not.toHaveBeenCalled();

        gate.resolve();
        await expect(flushPromise).resolves.toBeUndefined();
        await shutdownPromise;

        expect(settled).toHaveBeenCalledTimes(1);
        expect(providerFlush).not.toHaveBeenCalled();
      } finally {
        providerFlush.mockRestore();
      }
    });

    it("waits for a pending re-initialisation and flushes the new provider", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector-1/v1/logs"));
      const oldProvider = logs.getLoggerProvider();
      const gate = deferred();
      exporterAt(0).shutdown.mockImplementation(() => gate.promise);
      const providerFlush = jest.spyOn(LoggerProvider.prototype, "forceFlush");

      const reinitPromise = logger.initOTel(
        collectorConfig("http://collector-2/v1/logs"),
      );
      const flushPromise = logger.forceFlush();
      const settled = jest.fn();
      void flushPromise.then(settled);
      try {
        await new Promise((resolve) => setImmediate(resolve));
        expect(settled).not.toHaveBeenCalled();
        expect(providerFlush).not.toHaveBeenCalled();
        expect(logger.getLogger()).toBeUndefined();

        gate.resolve();
        await reinitPromise;
        await expect(flushPromise).resolves.toBeUndefined();

        expect(settled).toHaveBeenCalledTimes(1);
        expect(providerFlush).toHaveBeenCalledTimes(1);
        expect(providerFlush.mock.instances[0]).toBe(logs.getLoggerProvider());
        expect(logs.getLoggerProvider()).not.toBe(oldProvider);
        expect(logs.getLoggerProvider()).toBeInstanceOf(LoggerProvider);
        expect(logger.getLogger()).toBeDefined();
      } finally {
        providerFlush.mockRestore();
        gate.resolve();
        await logger.shutdown();
      }
    });

    it("clears the new provider when committing it fails after assignment", async () => {
      const logger = makeLogger();
      const getLoggerSpy = jest
        .spyOn(LoggerProvider.prototype, "getLogger")
        .mockImplementationOnce(() => {
          throw new Error("getLogger failed");
        });
      try {
        await expect(
          logger.initOTel(collectorConfig("http://collector/v1/logs")),
        ).rejects.toThrow("getLogger failed");
      } finally {
        getLoggerSpy.mockRestore();
      }

      expect(logger.getLogger()).toBeUndefined();
      expect(logs.getLoggerProvider()).not.toBeInstanceOf(LoggerProvider);
      expect(exporterAt(0).shutdown).toHaveBeenCalledTimes(1);
      await expect(logger.shutdown()).resolves.toBeUndefined();
    });

    it("does not change global registration while forceFlush is pending", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector/v1/logs"));
      const provider = logs.getLoggerProvider();
      const gate = deferred();
      const providerFlush = jest
        .spyOn(LoggerProvider.prototype, "forceFlush")
        .mockImplementation(() => gate.promise);
      try {
        const flushPromise = logger.forceFlush();
        await new Promise((resolve) => setImmediate(resolve));
        expect(providerFlush).toHaveBeenCalledTimes(1);
        expect(logs.getLoggerProvider()).toBe(provider);
        expect(logger.getLogger()).toBeDefined();

        gate.resolve();
        await flushPromise;
        expect(logs.getLoggerProvider()).toBe(provider);
        expect(logger.getLogger()).toBeDefined();
      } finally {
        gate.resolve();
        providerFlush.mockRestore();
        await logger.shutdown();
      }
    });

    it("resolves as a no-op after shutdown without touching the exporter", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector/v1/logs"));
      const exporter = exporterAt(0);

      await logger.shutdown();
      // shutdown() itself flushes; only new calls must be observed.
      const callsAfterShutdown = exporter.forceFlush.mock.calls.length;

      await expect(logger.forceFlush()).resolves.toBeUndefined();
      expect(exporter.forceFlush.mock.calls.length).toBe(callsAfterShutdown);
    });
  });

  describe("console log modes", () => {
    it("mirrors through console.log by default", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector/v1/logs"));

      logger.createModuleLogger("billing").info("mirrored");

      expect(logSpy).toHaveBeenCalledWith("[info] [billing] mirrored");
      await logger.shutdown();
    });

    it("honours the configured mode for loggers created before initOTel", async () => {
      const logger = makeLogger();
      const moduleLogger = logger.createModuleLogger("billing");

      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_CONSOLE_LOG_MODE: "never",
      });

      moduleLogger.info("pre-init");
      expect(logSpy).not.toHaveBeenCalled();

      await logger.shutdown();
      expect(exportedBodies(exporterAt(0))).toContain("[billing] pre-init");
    });

    it("fallback mirrors a pre-init logger when no logs endpoint is configured", async () => {
      const logger = makeLogger();
      const moduleLogger = logger.createModuleLogger("billing");

      await logger.initOTel({
        SERVICE_ID: "log-service",
        VERSION: "1.0.0",
        OPENTELEMETRY_CONSOLE_LOG_MODE: "fallback",
      });

      moduleLogger.info("pre-init-fallback");
      expect(logSpy).toHaveBeenCalledWith("[info] [billing] pre-init-fallback");
      await logger.shutdown();
    });

    it("changes the mode of existing loggers on re-initialisation", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_CONSOLE_LOG_MODE: "always",
      });
      const moduleLogger = logger.createModuleLogger("billing");

      moduleLogger.info("mirrored");
      expect(logSpy).toHaveBeenCalledWith("[info] [billing] mirrored");

      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_CONSOLE_LOG_MODE: "never",
      });

      moduleLogger.info("silent");
      expect(logSpy).not.toHaveBeenCalledWith("[info] [billing] silent");
      await logger.shutdown();
    });

    it("never suppresses console output while records are still exported", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_CONSOLE_LOG_MODE: "never",
      });

      logger.createModuleLogger("billing").info("silent");

      expect(logSpy).not.toHaveBeenCalled();
      await logger.shutdown();
      expect(exportedBodies(exporterAt(0))).toContain("[billing] silent");
    });

    it("warns once and behaves as always for an invalid mode", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_CONSOLE_LOG_MODE:
          "sometimes" as unknown as ConsoleLogMode,
      });

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("OPENTELEMETRY_CONSOLE_LOG_MODE"),
      );
      logger.createModuleLogger("billing").info("still mirrored");
      expect(logSpy).toHaveBeenCalledWith("[info] [billing] still mirrored");
      await logger.shutdown();
    });

    it("fallback mirrors only when no logs endpoint is configured", async () => {
      const withEndpoint = makeLogger();
      await withEndpoint.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_CONSOLE_LOG_MODE: "fallback",
      });
      withEndpoint.createModuleLogger("billing").info("not-mirrored");
      expect(logSpy).not.toHaveBeenCalled();
      await withEndpoint.shutdown();
      expect(exportedBodies(exporterAt(0))).toContain("[billing] not-mirrored");

      const withoutEndpoint = makeLogger();
      await withoutEndpoint.initOTel({
        SERVICE_ID: "log-service",
        VERSION: "1.0.0",
        OPENTELEMETRY_CONSOLE_LOG_MODE: "fallback",
      });
      withoutEndpoint.createModuleLogger("billing").warn("mirrored-fallback");
      expect(warnSpy).toHaveBeenCalledWith(
        "[warn] [billing] mirrored-fallback",
      );
      await withoutEndpoint.shutdown();
    });
  });

  describe("log levels", () => {
    it("drops debug and trace by default from both sinks", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector/v1/logs"));
      const moduleLogger = logger.createModuleLogger("billing");

      moduleLogger.debug("debug-detail");
      moduleLogger.trace("trace-detail");

      expect(debugSpy).not.toHaveBeenCalled();
      await logger.shutdown();
      expect(exportedBodies(exporterAt(0))).not.toContain(
        "[billing] debug-detail",
      );
      expect(exportedBodies(exporterAt(0))).not.toContain(
        "[billing] trace-detail",
      );
    });

    it("lets debug records through when the level allows it", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_LOG_LEVEL: "debug",
      });
      logger.createModuleLogger("billing").debug("debug-detail");

      expect(debugSpy).toHaveBeenCalledWith("[debug] [billing] debug-detail");
      await logger.shutdown();
      expect(exportedBodies(exporterAt(0))).toContain("[billing] debug-detail");
    });

    it("applies the level to loggers created before initOTel", async () => {
      const logger = makeLogger();
      const moduleLogger = logger.createModuleLogger("billing");

      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_LOG_LEVEL: "trace",
      });

      moduleLogger.trace("trace-detail");
      expect(debugSpy).toHaveBeenCalledWith("[trace] [billing] trace-detail");
      await logger.shutdown();
      expect(exportedBodies(exporterAt(0))).toContain("[billing] trace-detail");
    });

    it("warns once and behaves as info for an invalid level", async () => {
      const logger = makeLogger();
      await logger.initOTel({
        ...collectorConfig("http://collector/v1/logs"),
        OPENTELEMETRY_LOG_LEVEL: "verbose" as unknown as LogLevel,
      });

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("OPENTELEMETRY_LOG_LEVEL"),
      );
      logger.createModuleLogger("billing").debug("dropped");
      expect(debugSpy).not.toHaveBeenCalled();
      await logger.shutdown();
    });
  });

  describe("structured attributes", () => {
    it("creates a module logger with attributes and stays backward compatible", async () => {
      const logger = makeLogger();
      await logger.initOTel(collectorConfig("http://collector/v1/logs"));

      logger.createModuleLogger("billing", { tenant: "acme" }).info("hello");
      logger.createModuleLogger("billing").info("plain");

      expect(logSpy).toHaveBeenCalledWith("[info] [billing] hello tenant=acme");
      expect(logSpy).toHaveBeenCalledWith("[info] [billing] plain");
      await logger.shutdown();
    });
  });
});
