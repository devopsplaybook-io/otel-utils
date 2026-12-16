import { context, createContextKey, ROOT_CONTEXT } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import type { ConfigOTelInterface } from "./models/ConfigOTelInterface";
import type { StandardTracer as StandardTracerType } from "./StandardTracer";

type StandardTracerModule = typeof import("./StandardTracer");

const probeKey = createContextKey("spec.context-manager-probe");

function contextIsActive(): boolean {
  return (
    context.with(ROOT_CONTEXT.setValue(probeKey, true), () =>
      context.active().getValue(probeKey),
    ) === true
  );
}

const tracerConfig = (serviceId: string): ConfigOTelInterface => ({
  SERVICE_ID: serviceId,
  VERSION: "1.0.0",
});

// The context-manager guard is module-level state, so each test loads a fresh
// copy of the module to exercise a fresh startup.
function loadTracerModule(): StandardTracerModule {
  return require("./StandardTracer") as StandardTracerModule;
}

describe("StandardTracer context manager", () => {
  const createdTracers: StandardTracerType[] = [];
  let warnSpy: jest.SpyInstance;

  function track(tracer: StandardTracerType): StandardTracerType {
    createdTracers.push(tracer);
    return tracer;
  }

  function contextManagerWarnings(): unknown[][] {
    return warnSpy.mock.calls.filter((call) =>
      String(call[0]).includes(
        "A global context manager is already registered",
      ),
    );
  }

  beforeEach(() => {
    jest.resetModules();
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    for (const tracer of createdTracers.splice(0)) {
      await tracer.shutdown();
    }
    context.disable();
    warnSpy.mockRestore();
  });

  it("warns once and keeps an externally registered global context manager", () => {
    const { StandardTracer } = loadTracerModule();
    const external = new AsyncLocalStorageContextManager();
    external.enable();
    context.setGlobalContextManager(external);

    track(new StandardTracer(tracerConfig("svc-1")));
    track(new StandardTracer(tracerConfig("svc-2")));

    expect(contextIsActive()).toBe(true);
    expect(contextManagerWarnings()).toHaveLength(1);
    external.disable();
  });

  it("re-installs the context manager after it was disabled externally", async () => {
    const { StandardTracer } = loadTracerModule();
    const first = new StandardTracer(tracerConfig("svc-1"));
    expect(contextIsActive()).toBe(true);

    await first.shutdown();
    context.disable();
    expect(contextIsActive()).toBe(false);

    track(new StandardTracer(tracerConfig("svc-2")));

    expect(contextIsActive()).toBe(true);
    expect(contextManagerWarnings()).toHaveLength(0);
  });

  it("warns once when an external manager takes over after our manager was disabled", () => {
    const { StandardTracer } = loadTracerModule();
    track(new StandardTracer(tracerConfig("svc-1")));
    expect(contextIsActive()).toBe(true);

    context.disable();
    const external = new AsyncLocalStorageContextManager();
    external.enable();
    expect(context.setGlobalContextManager(external)).toBe(true);

    track(new StandardTracer(tracerConfig("svc-2")));
    expect(contextIsActive()).toBe(true);
    expect(contextManagerWarnings()).toHaveLength(1);

    track(new StandardTracer(tracerConfig("svc-3")));
    expect(contextManagerWarnings()).toHaveLength(1);
    external.disable();
  });

  it("warns and leaves context inactive when the global registration is lost to a race", () => {
    const { StandardTracer } = loadTracerModule();
    const freshContext = (
      require("@opentelemetry/api") as typeof import("@opentelemetry/api")
    ).context;
    const setSpy = jest
      .spyOn(freshContext, "setGlobalContextManager")
      .mockReturnValue(false);
    try {
      track(new StandardTracer(tracerConfig("svc-1")));

      expect(contextManagerWarnings()).toHaveLength(1);
      expect(contextIsActive()).toBe(false);
    } finally {
      setSpy.mockRestore();
    }
  });

  it("re-registers after a NodeSDK-style shutdown disabled an external manager", async () => {
    const { StandardTracer } = loadTracerModule();
    const external = new AsyncLocalStorageContextManager();
    external.enable();
    context.setGlobalContextManager(external);

    // Keeps the external manager, never replaces it.
    const first = new StandardTracer(tracerConfig("svc-1"));
    expect(contextManagerWarnings()).toHaveLength(1);
    expect(contextIsActive()).toBe(true);

    await first.shutdown();
    // NodeSDK.shutdown() -> context.disable().
    context.disable();
    external.disable();
    expect(contextIsActive()).toBe(false);

    track(new StandardTracer(tracerConfig("svc-2")));

    expect(contextIsActive()).toBe(true);
  });
});
