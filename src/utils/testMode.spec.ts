import {
  isOTelTestExportSuppressed,
  OTEL_TEST_EXPORT_OPT_IN,
  OTEL_TEST_MODE,
} from "./testMode";

describe("isOTelTestExportSuppressed", () => {
  it.each([
    ["test", undefined, true],
    ["test", "false", true],
    ["test", "1", true],
    ["test", "TRUE", true],
    ["test", "true", false],
    ["production", undefined, false],
    ["development", "false", false],
    [undefined, undefined, false],
  ])("NODE_ENV=%p opt-in=%p -> %p", (nodeEnv, optIn, expected) => {
    const env: NodeJS.ProcessEnv = {};
    if (nodeEnv !== undefined) {
      env.NODE_ENV = nodeEnv;
    }
    if (optIn !== undefined) {
      env[OTEL_TEST_EXPORT_OPT_IN] = optIn;
    }
    expect(isOTelTestExportSuppressed(env)).toBe(expected);
  });

  it("exports the test-mode constants", () => {
    expect(OTEL_TEST_MODE).toBe("test");
    expect(OTEL_TEST_EXPORT_OPT_IN).toBe("OPENTELEMETRY_TEST_EXPORT");
  });

  it("defaults to process.env", () => {
    const original = process.env.OPENTELEMETRY_TEST_EXPORT;
    try {
      process.env.NODE_ENV = "test";
      delete process.env.OPENTELEMETRY_TEST_EXPORT;
      expect(isOTelTestExportSuppressed()).toBe(true);
      process.env.OPENTELEMETRY_TEST_EXPORT = "true";
      expect(isOTelTestExportSuppressed()).toBe(false);
    } finally {
      if (original === undefined) {
        delete process.env.OPENTELEMETRY_TEST_EXPORT;
      } else {
        process.env.OPENTELEMETRY_TEST_EXPORT = original;
      }
    }
  });
});
