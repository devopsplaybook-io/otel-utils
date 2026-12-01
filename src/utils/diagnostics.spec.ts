import { diag, DiagLogLevel, type DiagLogger } from "@opentelemetry/api";
import {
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
  });
});
