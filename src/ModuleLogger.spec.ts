import type { Span } from "@opentelemetry/api";
import { SeverityNumber, type Logger as OTelLogger } from "@opentelemetry/api";
import { ModuleLogger, type ModuleLoggerOptions } from "./ModuleLogger";
import type { ConsoleLogMode, LogLevel } from "./models/ConfigOTelInterface";
import type { StandardLoggerInterface } from "./models/StandardLoggerInterface";

interface LoggerState {
  consoleMode?: () => ConsoleLogMode;
  logLevel?: () => LogLevel;
}

describe("ModuleLogger", () => {
  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;
  let debugSpy: jest.SpyInstance;
  let emit: jest.Mock;

  beforeEach(() => {
    emit = jest.fn();
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    debugSpy = jest.spyOn(console, "debug").mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
    debugSpy.mockRestore();
  });

  function createLogger(
    getLogger: () => OTelLogger | undefined,
    state: LoggerState = {},
  ): StandardLoggerInterface {
    return {
      getLogger,
      getConsoleMode: state.consoleMode ?? (() => "always"),
      getLogLevel: state.logLevel ?? (() => "info"),
    };
  }

  function loggerWithEmit(
    options?: ModuleLoggerOptions,
    state: LoggerState = {},
  ): ModuleLogger {
    const fakeLogger = { emit } as unknown as OTelLogger;
    return new ModuleLogger(
      "billing",
      createLogger(() => fakeLogger, state),
      options,
    );
  }

  function spanWith(spanId: string, traceId: string): Span {
    return {
      spanContext: () => ({ spanId, traceId }),
    } as unknown as Span;
  }

  function lastAttributes(): Record<string, unknown> {
    const record = emit.mock.calls[emit.mock.calls.length - 1][0] as {
      attributes: Record<string, unknown>;
    };
    return record.attributes;
  }

  function expectOnlyDefinedAttributes(): void {
    for (const [key, value] of Object.entries(lastAttributes())) {
      expect({ key, defined: value !== undefined }).toEqual({
        key,
        defined: true,
      });
    }
  }

  it("logs info to console.log and the OTel logger with the module attribute", () => {
    loggerWithEmit().info("hello");

    expect(logSpy).toHaveBeenCalledWith("[info] [billing] hello");
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith({
      severityNumber: SeverityNumber.INFO,
      severityText: "info",
      body: "[billing] hello",
      attributes: { "log.type": "custom", "log.module": "billing" },
    });
  });

  it("mirrors warnings through console.warn", () => {
    loggerWithEmit().warn("careful");

    expect(warnSpy).toHaveBeenCalledWith("[warn] [billing] careful");
    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        severityNumber: SeverityNumber.WARN,
        severityText: "warn",
        body: "[billing] careful",
      }),
    );
  });

  it("mirrors errors through console.error", () => {
    loggerWithEmit().error("failed");

    expect(errorSpy).toHaveBeenCalledWith("[error] [billing] failed");
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("logs errors without duplicating the stack in the record body", () => {
    const error = new Error("boom");
    loggerWithEmit().error("request failed", error);

    expect(emit).toHaveBeenCalledWith({
      severityNumber: SeverityNumber.ERROR,
      severityText: "error",
      body: "[billing] request failed",
      attributes: {
        "log.type": "custom",
        "log.module": "billing",
        "exception.type": "Error",
        "exception.message": "boom",
        "exception.stacktrace": error.stack,
      },
    });
  });

  it("appends the error details and stack to the console line", () => {
    const error = new Error("db down");
    loggerWithEmit().error("request failed", error);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      `[error] [billing] request failed — Error: db down\n${error.stack}`,
    );
  });

  it("appends trace and span ids to console lines that carry a span", () => {
    const span = spanWith("span-1", "trace-1");

    loggerWithEmit().error("failed", span);
    expect(errorSpy).toHaveBeenCalledWith(
      "[error] [billing] failed trace.id=trace-1 span.id=span-1",
    );

    loggerWithEmit().info("inside a span", span);
    expect(logSpy).toHaveBeenCalledWith(
      "[info] [billing] inside a span trace.id=trace-1 span.id=span-1",
    );
  });

  it("orders the error suffix, span ids and stack on combined lines", () => {
    const error = new Error("boom");

    loggerWithEmit().error("failed", error, spanWith("span-2", "trace-2"));

    expect(errorSpy).toHaveBeenCalledWith(
      `[error] [billing] failed — Error: boom trace.id=trace-2 span.id=span-2\n${error.stack}`,
    );
  });

  it("normalises a string error instead of losing its message", () => {
    loggerWithEmit().error("failed", "string-error");

    const attributes = lastAttributes();
    expect(attributes["exception.type"]).toBe("Error");
    expect(attributes["exception.message"]).toBe("string-error");
    expect(typeof attributes["exception.stacktrace"]).toBe("string");
    expectOnlyDefinedAttributes();
  });

  it("serialises a plain object error", () => {
    loggerWithEmit().error("failed", { code: 42 });

    const attributes = lastAttributes();
    expect(attributes["exception.type"]).toBe("Error");
    expect(attributes["exception.message"]).toBe('{"code":42}');
    expect(typeof attributes["exception.stacktrace"]).toBe("string");
    expectOnlyDefinedAttributes();
  });

  it("falls back when an error value cannot be serialised", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    loggerWithEmit().error("failed", circular);
    expect(lastAttributes()["exception.message"]).toBe("[object Object]");

    const unserialisable = () => undefined;
    unserialisable.toString = () => {
      throw new Error("no string form");
    };
    loggerWithEmit().error("failed", unserialisable);
    expect(lastAttributes()["exception.message"]).toBe("Unknown error");
  });

  it("adds no exception attributes without an error", () => {
    loggerWithEmit().error("failed");
    expect(lastAttributes()).toEqual({
      "log.type": "custom",
      "log.module": "billing",
    });

    loggerWithEmit().error("failed", null);
    expect(lastAttributes()).toEqual({
      "log.type": "custom",
      "log.module": "billing",
    });
  });

  it("omits exception.stacktrace when the error has no stack", () => {
    const error = new Error("no stack");
    delete error.stack;

    loggerWithEmit().error("failed", error);

    const attributes = lastAttributes();
    expect(attributes["exception.type"]).toBe("Error");
    expect(attributes["exception.message"]).toBe("no stack");
    expect(attributes).not.toHaveProperty("exception.stacktrace");
    expectOnlyDefinedAttributes();
  });

  it("treats a span passed as the second argument as context", () => {
    loggerWithEmit().error("failed", spanWith("span-1", "trace-1"));

    expect(errorSpy).toHaveBeenCalledWith(
      "[error] [billing] failed trace.id=trace-1 span.id=span-1",
    );
    expect(lastAttributes()).toEqual({
      "log.type": "custom",
      "log.module": "billing",
      "span.id": "span-1",
      "trace.id": "trace-1",
    });
  });

  it("adds span and trace ids when a span context is provided", () => {
    loggerWithEmit().info("inside a span", spanWith("span-1", "trace-1"));

    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        attributes: expect.objectContaining({
          "span.id": "span-1",
          "trace.id": "trace-1",
        }),
      }),
    );
  });

  it("combines exception attributes with a span context", () => {
    loggerWithEmit().error(
      "failed",
      new Error("boom"),
      spanWith("span-2", "trace-2"),
    );

    const attributes = lastAttributes();
    expect(attributes["exception.message"]).toBe("boom");
    expect(attributes["span.id"]).toBe("span-2");
    expect(attributes["trace.id"]).toBe("trace-2");
    expectOnlyDefinedAttributes();
  });

  describe("console modes", () => {
    it("always mirrors with and without an OTel logger", () => {
      loggerWithEmit({ consoleMode: "always" }).info("with logger");
      expect(logSpy).toHaveBeenCalledWith("[info] [billing] with logger");
      expect(emit).toHaveBeenCalledTimes(1);

      const withoutLogger = new ModuleLogger(
        "billing",
        createLogger(() => undefined),
        { consoleMode: "always" },
      );
      withoutLogger.info("without logger");
      expect(logSpy).toHaveBeenCalledWith("[info] [billing] without logger");
      expect(emit).toHaveBeenCalledTimes(1);
    });

    it("fallback mirrors only when no OTel logger is available", () => {
      loggerWithEmit({ consoleMode: "fallback" }).info("with logger");
      expect(logSpy).not.toHaveBeenCalled();
      expect(emit).toHaveBeenCalledTimes(1);

      const withoutLogger = new ModuleLogger(
        "billing",
        createLogger(() => undefined),
        { consoleMode: "fallback" },
      );
      withoutLogger.warn("without logger");
      expect(warnSpy).toHaveBeenCalledWith("[warn] [billing] without logger");
    });

    it("never disables console output while records are still emitted", () => {
      loggerWithEmit({ consoleMode: "never" }).error("silent");

      expect(logSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
      expect(emit).toHaveBeenCalledWith(
        expect.objectContaining({ severityText: "error" }),
      );
    });

    it("uses the standard logger console mode when no options are given", () => {
      new ModuleLogger(
        "billing",
        createLogger(() => undefined),
      ).info("legacy");
      expect(logSpy).toHaveBeenCalledWith("[info] [billing] legacy");
    });

    it("reads the console mode at emit time", () => {
      let mode: ConsoleLogMode = "never";
      const logger = loggerWithEmit(undefined, { consoleMode: () => mode });

      logger.info("silent");
      expect(logSpy).not.toHaveBeenCalled();

      mode = "always";
      logger.info("mirrored");
      expect(logSpy).toHaveBeenCalledWith("[info] [billing] mirrored");
    });

    it("prefers an explicit consoleMode override over the standard logger", () => {
      loggerWithEmit(
        { consoleMode: "always" },
        { consoleMode: () => "never" },
      ).info("forced");

      expect(logSpy).toHaveBeenCalledWith("[info] [billing] forced");
    });
  });

  describe("log levels", () => {
    it("drops debug and trace by default", () => {
      const logger = loggerWithEmit();

      logger.debug("debug-detail");
      logger.trace("trace-detail");

      expect(debugSpy).not.toHaveBeenCalled();
      expect(logSpy).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it("emits debug through console.debug when the level allows it", () => {
      loggerWithEmit(undefined, { logLevel: () => "debug" }).debug("dbg");

      expect(debugSpy).toHaveBeenCalledWith("[debug] [billing] dbg");
      expect(emit).toHaveBeenCalledWith({
        severityNumber: SeverityNumber.DEBUG,
        severityText: "debug",
        body: "[billing] dbg",
        attributes: { "log.type": "custom", "log.module": "billing" },
      });
    });

    it("emits trace through console.debug when the level allows it", () => {
      loggerWithEmit(undefined, { logLevel: () => "trace" }).trace("trc");

      expect(debugSpy).toHaveBeenCalledWith("[trace] [billing] trc");
      expect(emit).toHaveBeenCalledWith(
        expect.objectContaining({
          severityNumber: SeverityNumber.TRACE,
          severityText: "trace",
          body: "[billing] trc",
        }),
      );
    });

    it("drops info but keeps warn and error at warn level", () => {
      const logger = loggerWithEmit(undefined, { logLevel: () => "warn" });

      logger.info("dropped");
      logger.warn("kept");
      logger.error("kept-error");

      expect(logSpy).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith("[warn] [billing] kept");
      expect(errorSpy).toHaveBeenCalledWith("[error] [billing] kept-error");
      expect(emit).toHaveBeenCalledTimes(2);
    });

    it("reads the log level at emit time", () => {
      let level: LogLevel = "info";
      const logger = loggerWithEmit(undefined, { logLevel: () => level });

      logger.debug("dropped");
      expect(emit).not.toHaveBeenCalled();

      level = "debug";
      logger.debug("kept");
      expect(debugSpy).toHaveBeenCalledWith("[debug] [billing] kept");
      expect(emit).toHaveBeenCalledTimes(1);
    });
  });

  describe("structured attributes", () => {
    it("emits constructor attributes alongside the reserved ones", () => {
      const attrs = { "request.id": "req-1", tenant: "acme" };
      loggerWithEmit({ attributes: attrs }).info("hello");

      expect(emit).toHaveBeenCalledWith({
        severityNumber: SeverityNumber.INFO,
        severityText: "info",
        body: "[billing] hello",
        attributes: {
          "request.id": "req-1",
          tenant: "acme",
          "log.type": "custom",
          "log.module": "billing",
        },
      });
      expect(attrs).toEqual({ "request.id": "req-1", tenant: "acme" });
    });

    it("does not mutate caller attribute objects and drops undefined or null entries", () => {
      const constructorAttrs = {
        tenant: "acme",
        missing: undefined,
        nullable: null as unknown as string,
      };
      const perCallAttrs = {
        "request.id": "req-1",
        skipped: undefined,
      };
      const childAttrs = { attempt: 2 };
      const logger = loggerWithEmit({ attributes: constructorAttrs });

      logger.info("hello", perCallAttrs);
      const child = logger.child(childAttrs);
      child.info("child");

      expect(constructorAttrs).toEqual({
        tenant: "acme",
        missing: undefined,
        nullable: null,
      });
      expect(perCallAttrs).toEqual({
        "request.id": "req-1",
        skipped: undefined,
      });
      expect(childAttrs).toEqual({ attempt: 2 });
      expect(emit.mock.calls[0][0].attributes).toEqual({
        tenant: "acme",
        "request.id": "req-1",
        "log.type": "custom",
        "log.module": "billing",
      });
      expect(emit.mock.calls[1][0].attributes).toEqual({
        tenant: "acme",
        attempt: 2,
        "log.type": "custom",
        "log.module": "billing",
      });
    });

    it("preserves number, boolean and array attribute values", () => {
      loggerWithEmit().info("hello", {
        duration: 12.5,
        cached: false,
        tags: ["a", "b"],
      });

      expect(lastAttributes()).toEqual({
        duration: 12.5,
        cached: false,
        tags: ["a", "b"],
        "log.type": "custom",
        "log.module": "billing",
      });
    });

    it("keeps the no-attribute output when per-call attributes are empty or fully filtered", () => {
      loggerWithEmit().info("hello", {});
      expect(lastAttributes()).toEqual({
        "log.type": "custom",
        "log.module": "billing",
      });
      expect(logSpy).toHaveBeenCalledWith("[info] [billing] hello");

      const withBase = loggerWithEmit({ attributes: { tenant: "acme" } });
      withBase.info("hello", { "log.type": "spoofed", skipped: undefined });
      expect(lastAttributes()).toEqual({
        tenant: "acme",
        "log.type": "custom",
        "log.module": "billing",
      });
      expect(logSpy).toHaveBeenCalledWith("[info] [billing] hello tenant=acme");
    });

    it("keeps emitted attributes isolated from later mutations", () => {
      const constructorAttrs = { tenant: "acme" };
      const perCallAttrs = { "request.id": "r1" };
      const childAttrs = { attempt: 1 };
      const logger = loggerWithEmit({ attributes: constructorAttrs });
      const child = logger.child(childAttrs);

      logger.info("first", perCallAttrs);
      const first = lastAttributes();
      first["log.type"] = "mutated";
      first.tenant = "mutated";
      perCallAttrs["request.id"] = "r2";
      constructorAttrs.tenant = "changed";
      childAttrs.attempt = 2;

      logger.info("second");
      expect(lastAttributes()).toEqual({
        tenant: "acme",
        "log.type": "custom",
        "log.module": "billing",
      });

      child.info("child");
      expect(lastAttributes()).toEqual({
        tenant: "acme",
        attempt: 1,
        "log.type": "custom",
        "log.module": "billing",
      });
    });

    describe("child()", () => {
      it("inherits parent attributes, lets the child override them and isolates siblings", () => {
        const parent = loggerWithEmit({
          attributes: { tenant: "acme", region: "eu" },
        });
        const child = parent.child({
          tenant: "overridden",
          "request.id": "r1",
        });

        child.info("child-log");
        expect(lastAttributes()).toEqual({
          tenant: "overridden",
          region: "eu",
          "request.id": "r1",
          "log.type": "custom",
          "log.module": "billing",
        });

        parent.info("parent-log");
        expect(lastAttributes()).toEqual({
          tenant: "acme",
          region: "eu",
          "log.type": "custom",
          "log.module": "billing",
        });
      });

      it("inherits parent attributes unchanged for empty or filtered child attributes", () => {
        const parent = loggerWithEmit({ attributes: { tenant: "acme" } });

        parent.child({}).info("empty");
        expect(lastAttributes()).toEqual({
          tenant: "acme",
          "log.type": "custom",
          "log.module": "billing",
        });

        parent
          .child({ "log.type": "spoofed", skipped: undefined })
          .info("filtered");
        expect(lastAttributes()).toEqual({
          tenant: "acme",
          "log.type": "custom",
          "log.module": "billing",
        });

        loggerWithEmit().child().info("plain");
        expect(lastAttributes()).toEqual({
          "log.type": "custom",
          "log.module": "billing",
        });
      });

      it("merges attributes across multiple child levels", () => {
        const grandchild = loggerWithEmit({ attributes: { a: 1 } })
          .child({ b: 2 })
          .child({ c: 3 });

        grandchild.info("deep");

        expect(lastAttributes()).toEqual({
          a: 1,
          b: 2,
          c: 3,
          "log.type": "custom",
          "log.module": "billing",
        });
      });

      it("shares the module name and follows dynamic level and console mode", () => {
        let level: LogLevel = "info";
        let mode: ConsoleLogMode = "never";
        const parent = loggerWithEmit(undefined, {
          logLevel: () => level,
          consoleMode: () => mode,
        });
        const child = parent.child({ tenant: "acme" });

        child.debug("dropped");
        expect(emit).not.toHaveBeenCalled();

        level = "debug";
        child.debug("kept");
        expect(debugSpy).not.toHaveBeenCalled();
        expect(emit.mock.calls[0][0].attributes.tenant).toBe("acme");

        mode = "always";
        child.info("mirrored");
        expect(logSpy).toHaveBeenCalledWith(
          "[info] [billing] mirrored tenant=acme",
        );
      });

      it("keeps an explicit consoleMode override on children", () => {
        const child = loggerWithEmit(
          { consoleMode: "always" },
          { consoleMode: () => "never" },
        ).child({ tenant: "acme" });

        child.info("forced");
        expect(logSpy).toHaveBeenCalledWith(
          "[info] [billing] forced tenant=acme",
        );
      });

      it("returns a new logger without changing the parent when called without arguments", () => {
        const parent = loggerWithEmit({ attributes: { tenant: "acme" } });
        const copy = parent.child();

        expect(copy).not.toBe(parent);
        copy.info("copy");
        expect(lastAttributes().tenant).toBe("acme");
      });
    });

    describe("per-call attributes", () => {
      it("accepts attributes as the second argument for every level", () => {
        const logger = loggerWithEmit(undefined, { logLevel: () => "trace" });
        logger.trace("t", { "request.id": "t1" });
        expect(emit.mock.calls[0][0].attributes["request.id"]).toBe("t1");

        logger.debug("d", { "request.id": "d1" });
        expect(emit.mock.calls[1][0].attributes["request.id"]).toBe("d1");

        logger.info("i", { "request.id": "i1" });
        expect(emit.mock.calls[2][0].attributes["request.id"]).toBe("i1");

        logger.warn("w", { "request.id": "w1" });
        expect(emit.mock.calls[3][0].attributes["request.id"]).toBe("w1");
      });

      it("accepts both a span and trailing attributes", () => {
        const span = spanWith("span-1", "trace-1");
        loggerWithEmit().info("with span", span, {
          "request.id": "req-1",
        });

        expect(lastAttributes()).toEqual({
          "request.id": "req-1",
          "log.type": "custom",
          "log.module": "billing",
          "span.id": "span-1",
          "trace.id": "trace-1",
        });
        expect(logSpy).toHaveBeenCalledWith(
          "[info] [billing] with span trace.id=trace-1 span.id=span-1 request.id=req-1",
        );
      });

      it("merges attributes passed as second and third arguments with the later one winning", () => {
        loggerWithEmit().info(
          "hello",
          { tenant: "first", onlySecond: true },
          { tenant: "second", "request.id": "r1" },
        );

        expect(lastAttributes()).toEqual({
          tenant: "second",
          onlySecond: true,
          "request.id": "r1",
          "log.type": "custom",
          "log.module": "billing",
        });
      });

      it("lets per-call attributes override child and logger attributes", () => {
        const logger = loggerWithEmit({
          attributes: { tenant: "base", keep: 1 },
        });
        const child = logger.child({ tenant: "child", duration: 5 });

        child.info("hello", { tenant: "call", duration: 9 });

        expect(lastAttributes()).toEqual({
          tenant: "call",
          keep: 1,
          duration: 9,
          "log.type": "custom",
          "log.module": "billing",
        });
      });

      it("supports the error overload combinations", () => {
        const logger = loggerWithEmit();
        const span = spanWith("span-1", "trace-1");

        logger.error("full", new Error("boom"), span, {
          "request.id": "req-full",
        });
        expect(lastAttributes()).toEqual({
          "request.id": "req-full",
          "log.type": "custom",
          "log.module": "billing",
          "exception.type": "Error",
          "exception.message": "boom",
          "exception.stacktrace": expect.any(String),
          "span.id": "span-1",
          "trace.id": "trace-1",
        });

        logger.error("span-shifted", span, { "request.id": "req-span" });
        expect(lastAttributes()).toEqual({
          "request.id": "req-span",
          "log.type": "custom",
          "log.module": "billing",
          "span.id": "span-1",
          "trace.id": "trace-1",
        });

        logger.error("error-and-attrs", new Error("oops"), {
          "request.id": "req-err",
        });
        const attrs = lastAttributes();
        expect(attrs["request.id"]).toBe("req-err");
        expect(attrs["exception.message"]).toBe("oops");
        expect(attrs).not.toHaveProperty("span.id");
      });

      it("merges an error context object with trailing attributes", () => {
        loggerWithEmit().error(
          "boom",
          new Error("x"),
          { a: 1, tenant: "first" },
          { tenant: "second" },
        );

        expect(lastAttributes()).toEqual({
          a: 1,
          tenant: "second",
          "log.type": "custom",
          "log.module": "billing",
          "exception.type": "Error",
          "exception.message": "x",
          "exception.stacktrace": expect.any(String),
        });
      });

      it("prevents caller attributes from overriding reserved keys", () => {
        const logger = loggerWithEmit({
          attributes: {
            "log.type": "spoofed",
            "log.module": "spoofed",
            "exception.message": "spoofed",
            "span.id": "spoofed",
            "trace.id": "spoofed",
            "request.id": "kept",
          },
        });

        logger.error(
          "failed",
          new Error("real"),
          spanWith("span-1", "trace-1"),
          {
            "log.type": "spoofed-again",
            "log.module": "spoofed-again",
            "exception.type": "Spoofed",
            "exception.message": "spoofed-again",
            "span.id": "spoofed-again",
            "trace.id": "spoofed-again",
          },
        );

        expect(lastAttributes()).toEqual({
          "request.id": "kept",
          "log.type": "custom",
          "log.module": "billing",
          "exception.type": "Error",
          "exception.message": "real",
          "exception.stacktrace": expect.any(String),
          "span.id": "span-1",
          "trace.id": "trace-1",
        });
      });

      it("omits user-supplied reserved keys when no error or span is present", () => {
        loggerWithEmit().info("hello", {
          "log.type": "spoofed",
          "exception.message": "spoofed",
          "span.id": "spoofed",
          "request.id": "kept",
        });

        expect(lastAttributes()).toEqual({
          "request.id": "kept",
          "log.type": "custom",
          "log.module": "billing",
        });
      });
    });

    describe("console formatting", () => {
      it("appends attributes after error and span suffixes and before the stack", () => {
        const error = new Error("boom");
        loggerWithEmit({
          attributes: { tenant: "acme", duration: 12, cached: true },
        }).error("failed", error, spanWith("span-1", "trace-1"), {
          tags: ["a", "b"],
        });

        expect(errorSpy).toHaveBeenCalledWith(
          `[error] [billing] failed — Error: boom trace.id=trace-1 span.id=span-1 tenant=acme duration=12 cached=true tags=["a","b"]\n${error.stack}`,
        );
      });

      it("keeps the existing line format when no user attributes are present", () => {
        loggerWithEmit({ attributes: { "log.module": "ignored" } }).info(
          "plain",
        );

        expect(logSpy).toHaveBeenCalledWith("[info] [billing] plain");
      });
    });
  });
});
