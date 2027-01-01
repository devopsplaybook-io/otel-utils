import type { ConfigOTelInterface } from "../models/ConfigOTelInterface";
import { MAX_TIMER_MILLIS } from "./configValidation";
import { buildCollectorExporterOptions } from "./exporterConfig";

function config(
  overrides: Partial<ConfigOTelInterface> = {},
): ConfigOTelInterface {
  return {
    SERVICE_ID: "test-service",
    VERSION: "1.0.0",
    ...overrides,
  };
}

const URL = "https://collector:4318/v1/traces";
const VARIABLE = "OPENTELEMETRY_COLLECTOR_HTTP_TRACES";

describe("buildCollectorExporterOptions", () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  describe("defaults", () => {
    it("returns the documented defaults", () => {
      expect(buildCollectorExporterOptions(URL, config(), VARIABLE)).toEqual({
        url: URL,
        headers: {},
        timeoutMillis: 10000,
        compression: "none",
      });
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe("forwarding", () => {
    it("forwards headers, request timeout and gzip compression", () => {
      const options = buildCollectorExporterOptions(
        URL,
        config({
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: { "X-Tenant": "acme" },
          OPENTELEMETRY_COLLECTOR_HTTP_TIMEOUT_MILLIS: 5000,
          OPENTELEMETRY_COLLECTOR_HTTP_COMPRESSION: "gzip",
        }),
        VARIABLE,
      );

      expect(options).toEqual({
        url: URL,
        headers: { "X-Tenant": "acme" },
        timeoutMillis: 5000,
        compression: "gzip",
      });
    });

    it("clamps the HTTP timeout at the Node timer limit", () => {
      expect(
        buildCollectorExporterOptions(
          URL,
          config({
            OPENTELEMETRY_COLLECTOR_HTTP_TIMEOUT_MILLIS: MAX_TIMER_MILLIS,
          }),
          VARIABLE,
        ).timeoutMillis,
      ).toBe(MAX_TIMER_MILLIS);
      for (const value of [MAX_TIMER_MILLIS + 1, 1e15, "2147483648"]) {
        expect(
          buildCollectorExporterOptions(
            URL,
            config({ OPENTELEMETRY_COLLECTOR_HTTP_TIMEOUT_MILLIS: value }),
            VARIABLE,
          ).timeoutMillis,
        ).toBe(MAX_TIMER_MILLIS);
      }
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("falls back to the default timeout for invalid values", () => {
      expect(
        buildCollectorExporterOptions(
          URL,
          config({ OPENTELEMETRY_COLLECTOR_HTTP_TIMEOUT_MILLIS: 0 }),
          VARIABLE,
        ).timeoutMillis,
      ).toBe(10000);
    });
  });

  describe("header precedence", () => {
    it("keeps generic headers and adds the bearer token last", () => {
      const options = buildCollectorExporterOptions(
        URL,
        config({
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: { "X-Tenant": "acme" },
          OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "secret",
        }),
        VARIABLE,
      );

      expect(options.headers).toEqual({
        "X-Tenant": "acme",
        Authorization: "Bearer secret",
      });
    });

    it("removes a generic authorization header case-insensitively", () => {
      const options = buildCollectorExporterOptions(
        URL,
        config({
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
            authorization: "Basic abc",
            AUTHORIZATION: "Basic def",
          },
          OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "secret",
        }),
        VARIABLE,
      );

      expect(options.headers).toEqual({ Authorization: "Bearer secret" });
    });

    it("trims a padded bearer token before sending it", () => {
      const options = buildCollectorExporterOptions(
        URL,
        config({ OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "  secret  " }),
        VARIABLE,
      );

      expect(options.headers).toEqual({ Authorization: "Bearer secret" });
    });

    it("accepts a token padded with tabs and newlines around a clean value", () => {
      const options = buildCollectorExporterOptions(
        URL,
        config({ OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "\tsecret\n" }),
        VARIABLE,
      );

      expect(options.headers).toEqual({ Authorization: "Bearer secret" });
    });

    it.each(["", "   "])(
      "treats a blank authorization header (%p) as unset",
      (authorization) => {
        const options = buildCollectorExporterOptions(
          "http://collector:4318/v1/traces",
          config({ OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: authorization }),
          VARIABLE,
        );

        expect(options.headers).toEqual({});
        expect(warnSpy).not.toHaveBeenCalled();
      },
    );

    it("still warns with the generic wording for a blank token plus a generic header", () => {
      buildCollectorExporterOptions(
        "http://collector:4318/v1/traces",
        config({
          OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "   ",
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
            Authorization: "Bearer generic-secret",
          },
        }),
        VARIABLE,
      );

      expect(warnSpy).toHaveBeenCalledTimes(1);
      const message = warnSpy.mock.calls[0][0] as string;
      expect(message).toContain("OPENTELEMETRY_COLLECTOR_HTTP_HEADERS");
      expect(message).not.toContain("generic-secret");
    });

    it("preserves a __proto__ generic header as an own property", () => {
      const generic = JSON.parse('{"__proto__":"x","X-Good":"y"}') as Record<
        string,
        string
      >;
      const options = buildCollectorExporterOptions(
        URL,
        config({ OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: generic }),
        VARIABLE,
      );

      expect(Object.keys(options.headers).sort()).toEqual(
        ["X-Good", "__proto__"].sort(),
      );
      expect(
        Object.getOwnPropertyDescriptor(options.headers, "__proto__"),
      ).toEqual({
        value: "x",
        enumerable: true,
        writable: true,
        configurable: true,
      });
    });

    it("keeps a generic authorization header when no bearer token is set", () => {
      const options = buildCollectorExporterOptions(
        URL,
        config({
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: { Authorization: "Api-Key k" },
        }),
        VARIABLE,
      );

      expect(options.headers).toEqual({ Authorization: "Api-Key k" });
    });
  });

  describe("URL safety", () => {
    it("rejects malformed and non-http(s) URLs naming the variable", () => {
      expect(() =>
        buildCollectorExporterOptions("not a url", config(), VARIABLE),
      ).toThrow(`[otel-utils] ${VARIABLE} must be a valid http(s) URL`);
      expect(() =>
        buildCollectorExporterOptions(
          "ftp://collector/v1/traces",
          config(),
          VARIABLE,
        ),
      ).toThrow(`[otel-utils] ${VARIABLE} must be a valid http(s) URL`);
    });

    it("rejects invalid headers", () => {
      expect(() =>
        buildCollectorExporterOptions(
          URL,
          config({
            OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: "nope" as unknown as Record<
              string,
              string
            >,
          }),
          VARIABLE,
        ),
      ).toThrow("OPENTELEMETRY_COLLECTOR_HTTP_HEADERS must be an object");
    });

    it("rejects a bearer token containing control characters before warning", () => {
      expect(() =>
        buildCollectorExporterOptions(
          "http://collector:4318/v1/traces",
          config({ OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "se\ncret" }),
          VARIABLE,
        ),
      ).toThrow(
        "[otel-utils] OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER must not contain CR/LF or other control characters",
      );
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("rejects a header value containing CR/LF at config time", () => {
      expect(() =>
        buildCollectorExporterOptions(
          URL,
          config({
            OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
              "X-Tenant": "bad\r\nvalue",
            },
          }),
          VARIABLE,
        ),
      ).toThrow(
        '[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_HEADERS["X-Tenant"] must not contain CR/LF or other control characters',
      );
    });

    it("rejects an invalid header name at config time naming the field", () => {
      expect(() =>
        buildCollectorExporterOptions(
          URL,
          config({
            OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: { "X Foo": "value" },
          }),
          VARIABLE,
        ),
      ).toThrow(
        '[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_HEADERS header name "X Foo" must be a valid HTTP header name (RFC 7230 token)',
      );
    });

    it("rejects a header value with non-Latin-1 characters naming the key", () => {
      expect(() =>
        buildCollectorExporterOptions(
          URL,
          config({
            OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: { "X-Tenant": "emoji 😀" },
          }),
          VARIABLE,
        ),
      ).toThrow(
        '[otel-utils] OPENTELEMETRY_COLLECTOR_HTTP_HEADERS["X-Tenant"] must contain only ISO-8859-1 characters allowed in an HTTP header value',
      );
    });

    it("rejects a padded bearer token with control characters", () => {
      expect(() =>
        buildCollectorExporterOptions(
          "http://collector:4318/v1/traces",
          config({
            OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "  se\ncret  ",
          }),
          VARIABLE,
        ),
      ).toThrow(
        "[otel-utils] OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER must not contain CR/LF or other control characters",
      );
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("rejects a padded bearer token with non-Latin-1 characters", () => {
      expect(() =>
        buildCollectorExporterOptions(
          "http://collector:4318/v1/traces",
          config({
            OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "  se😀cret  ",
          }),
          VARIABLE,
        ),
      ).toThrow(
        "[otel-utils] OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER must contain only ISO-8859-1 characters allowed in an HTTP header value",
      );
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("rejects a bearer token with non-Latin-1 characters before warning", () => {
      expect(() =>
        buildCollectorExporterOptions(
          "http://collector:4318/v1/traces",
          config({ OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "se😀cret" }),
          VARIABLE,
        ),
      ).toThrow(
        "[otel-utils] OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER must contain only ISO-8859-1 characters allowed in an HTTP header value",
      );
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe("plain HTTP warning", () => {
    it("warns exactly once when a bearer token is sent over http", () => {
      buildCollectorExporterOptions(
        "http://collector:4318/v1/traces",
        config({ OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "secret" }),
        VARIABLE,
      );

      expect(warnSpy).toHaveBeenCalledTimes(1);
      const message = warnSpy.mock.calls[0][0] as string;
      expect(message).toContain("plain HTTP");
      expect(message).not.toContain("secret");
    });

    it("does not warn for https with a bearer token", () => {
      buildCollectorExporterOptions(
        URL,
        config({ OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "secret" }),
        VARIABLE,
      );

      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("does not warn for http without a bearer token", () => {
      buildCollectorExporterOptions(
        "http://collector:4318/v1/traces",
        config(),
        VARIABLE,
      );

      expect(warnSpy).not.toHaveBeenCalled();
    });

    it.each(["Authorization", "authorization", "AUTHORIZATION"])(
      "warns once without printing the value for a generic %s header over http",
      (headerName) => {
        buildCollectorExporterOptions(
          "http://collector:4318/v1/traces",
          config({
            OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
              [headerName]: "Bearer generic-secret",
            },
          }),
          VARIABLE,
        );

        expect(warnSpy).toHaveBeenCalledTimes(1);
        const message = warnSpy.mock.calls[0][0] as string;
        expect(message).toContain("plain HTTP");
        expect(message).toContain("OPENTELEMETRY_COLLECTOR_HTTP_HEADERS");
        expect(message).not.toContain("generic-secret");
      },
    );

    it("does not warn for a generic authorization header over https", () => {
      buildCollectorExporterOptions(
        URL,
        config({
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
            Authorization: "Bearer generic-secret",
          },
        }),
        VARIABLE,
      );

      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("replaces a generic authorization header and warns once with the bearer wording", () => {
      const options = buildCollectorExporterOptions(
        "http://collector:4318/v1/traces",
        config({
          OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: {
            Authorization: "Bearer generic-secret",
          },
          OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "secret",
        }),
        VARIABLE,
      );

      expect(options.headers).toEqual({ Authorization: "Bearer secret" });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const message = warnSpy.mock.calls[0][0] as string;
      expect(message).toContain("OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER");
      expect(message).not.toContain("secret");
      expect(message).not.toContain("generic-secret");
    });

    it("throws on invalid headers before emitting the plain HTTP warning", () => {
      expect(() =>
        buildCollectorExporterOptions(
          "http://collector:4318/v1/traces",
          config({
            OPENTELEMETRY_COLLECTOR_HTTP_HEADERS: { "X Foo": "value" },
            OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER: "secret",
          }),
          VARIABLE,
        ),
      ).toThrow("must be a valid HTTP header name");
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });
});
