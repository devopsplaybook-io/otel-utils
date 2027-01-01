import { diag, DiagLogLevel, type DiagLogger } from "@opentelemetry/api";
import {
  collectRedactionSecrets,
  configureDiagnostics,
  createRedactingConsoleLogger,
  DIAG_LEVEL_VALUES,
} from "./diagnostics";

const TOKEN = "super-secret-token";

describe("diagnostics", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    diag.disable();
  });

  describe("configureDiagnostics", () => {
    it("does not install a logger when the option is unset", () => {
      const setLoggerSpy = jest.spyOn(diag, "setLogger");

      configureDiagnostics({});

      expect(setLoggerSpy).not.toHaveBeenCalled();
    });

    it("does not install a logger when the option is none", () => {
      const setLoggerSpy = jest.spyOn(diag, "setLogger");

      configureDiagnostics({ OPENTELEMETRY_DIAG_LOG_LEVEL: "none" });

      expect(setLoggerSpy).not.toHaveBeenCalled();
    });

    it.each<[keyof typeof DIAG_LEVEL_VALUES, DiagLogLevel]>([
      ["error", DiagLogLevel.ERROR],
      ["warn", DiagLogLevel.WARN],
      ["info", DiagLogLevel.INFO],
      ["debug", DiagLogLevel.DEBUG],
      ["verbose", DiagLogLevel.VERBOSE],
    ])(
      "registers a console logger at the %s level",
      (level, expectedLogLevel) => {
        const setLoggerSpy = jest.spyOn(diag, "setLogger");

        configureDiagnostics({ OPENTELEMETRY_DIAG_LOG_LEVEL: level });

        expect(setLoggerSpy).toHaveBeenCalledTimes(1);
        const logger = setLoggerSpy.mock.calls[0][0] as DiagLogger;
        const options = setLoggerSpy.mock.calls[0][1] as unknown as {
          logLevel: DiagLogLevel;
          suppressOverrideMessage: boolean;
        };
        for (const method of [
          "error",
          "warn",
          "info",
          "debug",
          "verbose",
        ] as const) {
          expect(typeof logger[method]).toBe("function");
        }
        expect(options).toEqual({
          logLevel: expectedLogLevel,
          suppressOverrideMessage: true,
        });
      },
    );

    it("warns once and does not register a logger on an invalid level", () => {
      const setLoggerSpy = jest.spyOn(diag, "setLogger");
      const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});

      configureDiagnostics({
        OPENTELEMETRY_DIAG_LOG_LEVEL: "loud" as never,
      });

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(setLoggerSpy).not.toHaveBeenCalled();
    });

    it("redacts a generic Authorization header and its credential over generic headers", () => {
      const setLoggerSpy = jest.spyOn(diag, "setLogger");
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});

      configureDiagnostics({
        OPENTELEMETRY_DIAG_LOG_LEVEL: "error",
        OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
          Authorization: "Bearer generic-secret",
        },
      });

      const logger = setLoggerSpy.mock.calls[0][0] as DiagLogger;
      logger.error(
        "headers",
        { authorization: "Bearer generic-secret" },
        "token generic-secret",
      );

      const output = errorSpy.mock.calls[0][0] as string;
      expect(output).toContain("[REDACTED]");
      expect(output).not.toContain("generic-secret");
      expect(output).not.toContain("Bearer generic-secret");
    });

    it("never throws on malformed headers", () => {
      const setLoggerSpy = jest.spyOn(diag, "setLogger");

      for (const headers of [null, "nope", 42, ["a"], { Authorization: 42 }]) {
        expect(() =>
          configureDiagnostics({
            OPENTELEMETRY_DIAG_LOG_LEVEL: "error",
            OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: headers as unknown as Record<
              string,
              string
            >,
          }),
        ).not.toThrow();
      }
      expect(setLoggerSpy).toHaveBeenCalledTimes(5);
    });
  });

  describe("collectRedactionSecrets", () => {
    it("collects the bearer token, generic Authorization values and credentials", () => {
      expect(
        collectRedactionSecrets({
          OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "bearer-token",
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
            authorization: " Bearer generic-secret ",
            "X-Tenant": "ignored",
          },
        }),
      ).toEqual(["Bearer generic-secret", "generic-secret", "bearer-token"]);
    });

    it("adds the trimmed bearer token so the token actually sent is redacted", () => {
      expect(
        collectRedactionSecrets({
          OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "  padded-token  ",
        }),
      ).toEqual(["padded-token"]);
    });

    it("ignores a whitespace-only bearer token", () => {
      expect(
        collectRedactionSecrets({
          OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "   ",
        }),
      ).toEqual([]);
    });

    it("redacts the trimmed token in the redacting logger output", () => {
      const setLoggerSpy = jest.spyOn(diag, "setLogger");
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});

      configureDiagnostics({
        OPENTELEMETRY_DIAG_LOG_LEVEL: "error",
        OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "  padded-token  ",
      });

      const logger = setLoggerSpy.mock.calls[0][0] as DiagLogger;
      logger.error("authorization: Bearer padded-token");

      const output = errorSpy.mock.calls[0][0] as string;
      expect(output).toContain("[REDACTED]");
      expect(output).not.toContain("padded-token");
    });

    it("ignores missing, blank and non-string values", () => {
      expect(collectRedactionSecrets({})).toEqual([]);
      expect(
        collectRedactionSecrets({
          OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "",
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
            Authorization: "   ",
            "X-Other": "value",
          },
        }),
      ).toEqual([]);
      expect(
        collectRedactionSecrets({
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
            Authorization: 42,
          } as unknown as Record<string, string>,
        }),
      ).toEqual([]);
    });

    it("handles non-object header maps defensively", () => {
      for (const headers of [null, "headers", 42, ["a"]]) {
        expect(
          collectRedactionSecrets({
            OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: headers as unknown as Record<
              string,
              string
            >,
          }),
        ).toEqual([]);
      }
    });

    it("deduplicates secrets and keeps only a single-scheme value as-is", () => {
      expect(
        collectRedactionSecrets({
          OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "same",
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
            authorization: "same",
            Authorization: "Api-Key",
          },
        }),
      ).toEqual(["Api-Key", "same"]);
    });
  });

  describe("createRedactingConsoleLogger", () => {
    const consoleMethods = {
      error: "error",
      warn: "warn",
      info: "info",
      debug: "debug",
      verbose: "trace",
    } as const;

    it.each(Object.keys(consoleMethods) as (keyof DiagLogger)[])(
      "redacts the bearer token from %s output",
      (level) => {
        const consoleSpy = jest
          .spyOn(console, consoleMethods[level as keyof typeof consoleMethods])
          .mockImplementation(() => {}) as jest.SpyInstance;
        const logger = createRedactingConsoleLogger(TOKEN);

        logger[level](
          "export failed",
          { authorization: `Bearer ${TOKEN}` },
          new Error(`boom ${TOKEN}`),
        );

        expect(consoleSpy).toHaveBeenCalledTimes(1);
        const output = consoleSpy.mock.calls[0][0] as string;
        expect(output).toContain("[otel-utils][otel-diag]");
        expect(output).toContain("export failed");
        expect(output).toContain("[REDACTED]");
        expect(output).not.toContain(TOKEN);
      },
    );

    it("passes arguments through untouched when no token is configured", () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const logger = createRedactingConsoleLogger();
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      const noStack = new Error("message-only error");
      noStack.stack = undefined;

      logger.error("plain message", circular, { ok: true }, undefined, noStack);

      const output = errorSpy.mock.calls[0][0] as string;
      expect(output).toContain("plain message");
      expect(output).not.toContain("[REDACTED]");
      expect(output).toContain("[object Object]");
      expect(output).toContain('{"ok":true}');
      expect(output).toContain("undefined");
      expect(output).toContain("message-only error");
    });

    it.each(Object.keys(consoleMethods) as (keyof DiagLogger)[])(
      "redacts multiple secrets longest-first from %s output",
      (level) => {
        const consoleSpy = jest
          .spyOn(console, consoleMethods[level as keyof typeof consoleMethods])
          .mockImplementation(() => {}) as jest.SpyInstance;
        const logger = createRedactingConsoleLogger([
          "generic-secret",
          "Bearer generic-secret",
          "",
        ]);

        logger[level]("failed with Bearer generic-secret and generic-secret");

        const output = consoleSpy.mock.calls[0][0] as string;
        expect(output).toContain("[REDACTED]");
        expect(output).not.toContain("generic-secret");
        expect(output).not.toContain("Bearer generic-secret");
      },
    );
  });
});
