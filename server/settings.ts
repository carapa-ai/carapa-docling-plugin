/** Docling settings. Read from the environment on each call so tests can change them. */

/** Largest input file the tool reads and sends to docling-serve (bytes). */
export const MAX_INPUT_BYTES = 50 * 1024 * 1024;

/** Default deadline for one conversion. */
const DEFAULT_TIMEOUT_MS = 120_000;

/** Base URL of docling-serve without a trailing slash; '' when not configured. */
export function doclingUrl(): string {
  return (process.env.DOCLING_URL ?? '').trim().replace(/\/+$/, '');
}

/** Shared secret sent as `X-Api-Key`; '' when docling-serve runs without one. */
export function doclingApiKey(): string {
  return (process.env.DOCLING_API_KEY ?? '').trim();
}

/** Opt-in: `ENABLE_DOCLING=true` and a `DOCLING_URL`. */
export function isDoclingEnabled(): boolean {
  return process.env.ENABLE_DOCLING === 'true' && doclingUrl() !== '';
}

/** Deadline for one conversion in ms (`DOCLING_TIMEOUT_MS`, default 120000). */
export function doclingTimeoutMs(): number {
  const value = Number(process.env.DOCLING_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_TIMEOUT_MS;
}
