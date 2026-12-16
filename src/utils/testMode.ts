export const OTEL_TEST_MODE = "test";
export const OTEL_TEST_EXPORT_OPT_IN = "OPENTELEMETRY_TEST_EXPORT";

export function isOTelTestExportSuppressed(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    env.NODE_ENV === OTEL_TEST_MODE && env[OTEL_TEST_EXPORT_OPT_IN] !== "true"
  );
}
