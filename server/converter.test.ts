import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { convertWithDocling, DoclingError } from './converter.js';

const realFetch = globalThis.fetch;
const ENV_KEYS = ['DOCLING_URL', 'DOCLING_API_KEY'] as const;
const savedEnv: Record<string, string | undefined> = {};

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
let answer: () => Response | Promise<Response> = () => ok('# Title');

const ok = (md: string, status = 'success') =>
  Response.json({ status, document: { md_content: md }, errors: [] });

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env.DOCLING_URL = 'http://docling:5001/';
  delete process.env.DOCLING_API_KEY;
  calls = [];
  answer = () => ok('# Title');
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return answer();
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

const input = {
  buffer: Buffer.from('%PDF-1.4'),
  filename: 'a.pdf',
  mimetype: 'application/pdf',
};

describe('convertWithDocling', () => {
  test('posts the bytes as multipart to /v1/convert/file with OCR off', async () => {
    expect(await convertWithDocling(input)).toEqual({ markdown: '# Title' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://docling:5001/v1/convert/file');
    expect(calls[0].init.method).toBe('POST');
    const form = calls[0].init.body as FormData;
    const file = form.get('files') as File;
    expect(file.name).toBe('a.pdf');
    expect(await file.text()).toBe('%PDF-1.4');
    expect(form.get('to_formats')).toBe('md');
    expect(form.get('do_ocr')).toBe('false');
    expect(form.get('image_export_mode')).toBe('placeholder');
    expect(form.get('include_images')).toBe('false');
    expect(form.get('abort_on_error')).toBe('false');
    expect(form.has('http_sources')).toBe(false);
    expect(calls[0].init.headers).toBeUndefined();
  });

  test('turns OCR on only when asked and sends the API key when set', async () => {
    process.env.DOCLING_API_KEY = 'k-1';
    await convertWithDocling(input, { ocr: true });
    expect((calls[0].init.body as FormData).get('do_ocr')).toBe('true');
    expect(calls[0].init.headers).toEqual({ 'X-Api-Key': 'k-1' });
  });

  test('never targets /v1/convert/source', async () => {
    await convertWithDocling(input);
    await convertWithDocling(input, { ocr: true });
    expect(calls.every((c) => !c.url.includes('/v1/convert/source'))).toBe(
      true,
    );
  });

  test('rejects with a short error for failure, HTTP errors and empty text', async () => {
    answer = () =>
      Response.json({
        status: 'failure',
        errors: [{ error_message: 'bad pdf' }],
      });
    await expect(convertWithDocling(input)).rejects.toThrow(
      'conversion failed: bad pdf',
    );

    answer = () => new Response('<secret body>', { status: 500 });
    const err = await convertWithDocling(input).catch((e) => e);
    expect(err).toBeInstanceOf(DoclingError);
    expect(err.message).toBe('docling-serve answered HTTP 500');
    expect(err.message).not.toContain('secret');

    answer = () => ok('  ');
    await expect(convertWithDocling(input)).rejects.toThrow('no text');
  });

  test('reports an unreachable service and an aborted call', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('connect ECONNREFUSED');
    }) as unknown as typeof fetch;
    const down = await convertWithDocling(input).catch((e) => e);
    expect(down.kind).toBe('unavailable');

    const controller = new AbortController();
    controller.abort();
    const aborted = await convertWithDocling(input, {
      signal: controller.signal,
    }).catch((e) => e);
    expect(aborted.kind).toBe('timeout');
  });
});
