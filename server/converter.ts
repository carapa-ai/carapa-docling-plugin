/**
 * docling-serve client. Only `POST /v1/convert/file` is used, with the bytes
 * the board read itself: the plugin never sends a URL (`/v1/convert/source`,
 * `http_sources`), because docling-serve would fetch it from inside its network.
 */
import type {
  DocumentConverter,
  DocumentConverterInput,
  DocumentConverterOptions,
} from '../../../src/modules/host/document-converter.js';
import { doclingApiKey, doclingUrl } from './settings.js';

export type DoclingErrorKind = 'unavailable' | 'timeout' | 'failed';

/** A conversion failure with a short, agent-safe message (never a response body). */
export class DoclingError extends Error {
  constructor(
    readonly kind: DoclingErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'DoclingError';
  }
}

/** Longest docling-serve error reason copied into a message. */
const MAX_REASON_CHARS = 200;

type ConvertResponse = {
  status?: unknown;
  document?: { md_content?: unknown } | null;
  errors?: Array<{ error_message?: unknown }>;
};

/** First error message docling-serve reported, shortened; '' when there is none. */
function shortReason(body: ConvertResponse | null): string {
  const message = body?.errors?.find(
    (e) => typeof e?.error_message === 'string',
  )?.error_message as string | undefined;
  return message ? message.replace(/\s+/g, ' ').slice(0, MAX_REASON_CHARS) : '';
}

export const convertWithDocling: DocumentConverter = async (
  input: DocumentConverterInput,
  options?: DocumentConverterOptions,
) => {
  const base = doclingUrl();
  if (!base) throw new DoclingError('unavailable', 'DOCLING_URL is not set');

  const form = new FormData();
  form.append(
    'files',
    new Blob([new Uint8Array(input.buffer)], {
      type: input.mimetype || 'application/octet-stream',
    }),
    input.filename,
  );
  form.append('to_formats', 'md');
  // docling-serve defaults do_ocr to true; OCR is opt-in per call.
  form.append('do_ocr', options?.ocr ? 'true' : 'false');
  form.append('image_export_mode', 'placeholder');
  form.append('include_images', 'false');
  form.append('abort_on_error', 'false');

  const apiKey = doclingApiKey();
  let res: Response;
  try {
    res = await fetch(`${base}/v1/convert/file`, {
      method: 'POST',
      headers: apiKey ? { 'X-Api-Key': apiKey } : undefined,
      body: form,
      signal: options?.signal,
    });
  } catch (err) {
    if (options?.signal?.aborted) {
      throw new DoclingError('timeout', 'conversion timed out or was stopped');
    }
    throw new DoclingError(
      'unavailable',
      `docling-serve is unreachable (${err instanceof Error ? err.name : 'error'})`,
    );
  }

  if (!res.ok) {
    throw new DoclingError(
      res.status === 401 || res.status === 403 ? 'unavailable' : 'failed',
      `docling-serve answered HTTP ${res.status}`,
    );
  }

  let body: ConvertResponse | null;
  try {
    body = (await res.json()) as ConvertResponse;
  } catch (err) {
    if (options?.signal?.aborted) {
      throw new DoclingError('timeout', 'conversion timed out or was stopped');
    }
    throw new DoclingError('failed', 'docling-serve sent an unreadable answer');
  }

  const markdown = body?.document?.md_content;
  if (body?.status === 'failure') {
    const reason = shortReason(body);
    throw new DoclingError(
      'failed',
      `conversion failed${reason ? `: ${reason}` : ''}`,
    );
  }
  if (typeof markdown !== 'string' || !markdown.trim()) {
    throw new DoclingError('failed', 'the document produced no text');
  }
  return { markdown };
};
