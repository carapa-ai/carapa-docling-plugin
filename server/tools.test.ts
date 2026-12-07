import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../../../src/config.js';
import { initDatabase } from '../../../src/db.js';
import { getDocumentConverter } from '../../../src/lib/document-converter.js';
import { registerModule } from '../../../src/modules/loader.js';
import { groupArtifactsDir } from '../../../src/modules/chat/artifacts.js';
import { TOOLSET_MODULES } from '../../../src/modules/tools/registry.js';
import {
  effectiveContainerUploadDir,
  effectiveProjectUploadDir,
} from '../../../src/sandbox/effective-settings.js';
import {
  getGroupByFolder,
  loadState,
  registerGroup,
  unregisterGroup,
} from '../../../src/state-manager.js';
import doclingModule from './index.js';
import { createConvertDocumentTool, MAX_INLINE_CHARS } from './tools.js';

const realFetch = globalThis.fetch;
const ENV_KEYS = ['ENABLE_DOCLING', 'DOCLING_URL', 'DOCLING_API_KEY'] as const;
const savedEnv: Record<string, string | undefined> = {};

const suffix = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const mine = `docling-mine-${suffix}`;
const other = `docling-other-${suffix}`;
const NAME = '1-abcdef01-a.pdf';

let myUploads = '';
let myContainerDir = '';
let otherUploads = '';
let fetchCalls: string[] = [];
let markdown = '# Title';
let fail = false;

const ctx = (group = mine, permissions?: Record<string, string[]>) => ({
  group_folder: group,
  permissions: permissions ?? { [group]: ['docling:convert'] },
});

const run = (args: Record<string, unknown>, context = ctx()) =>
  createConvertDocumentTool().handler(args, {} as never, context);

async function register(folder: string) {
  const jid = `${folder}@web`;
  await registerGroup(jid, {
    jid,
    name: folder,
    folder,
    trigger: `@${folder}`,
    added_at: new Date().toISOString(),
    settings: { defaultSandboxInstance: `docling-${folder}` },
  });
  return getGroupByFolder(folder)!;
}

beforeAll(async () => {
  await initDatabase(':memory:');
  await loadState();
  const group = await register(mine);
  const otherGroup = await register(other);
  myUploads = effectiveProjectUploadDir(group, DATA_DIR);
  myContainerDir = effectiveContainerUploadDir(group);
  otherUploads = effectiveProjectUploadDir(otherGroup, DATA_DIR);
  fs.mkdirSync(myUploads, { recursive: true });
  fs.mkdirSync(otherUploads, { recursive: true });
  fs.writeFileSync(path.join(myUploads, NAME), 'pdf bytes');
  fs.writeFileSync(path.join(otherUploads, NAME), 'other pdf');
  fs.mkdirSync(path.join(groupArtifactsDir(mine), 'sub'), { recursive: true });
  fs.writeFileSync(path.join(groupArtifactsDir(mine), 'sub/r.docx'), 'docx');
});

afterAll(async () => {
  for (const folder of [mine, other]) {
    await unregisterGroup(`${folder}@web`);
    fs.rmSync(groupArtifactsDir(folder), { recursive: true, force: true });
  }
  fs.rmSync(path.dirname(myUploads), { recursive: true, force: true });
});

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env.DOCLING_URL = 'http://docling:5001';
  fetchCalls = [];
  markdown = '# Title';
  fail = false;
  globalThis.fetch = (async (url: unknown) => {
    fetchCalls.push(String(url));
    if (fail) return new Response('boom', { status: 500 });
    return Response.json({ status: 'success', document: { md_content: markdown } });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe('convert_document', () => {
  test('converts an own upload and an own artifact', async () => {
    expect(await run({ path: `${myContainerDir}/${NAME}` })).toBe('# Title');
    expect(await run({ path: 'artifacts/sub/r.docx', ocr: true })).toBe('# Title');
    expect(fetchCalls).toEqual([
      'http://docling:5001/v1/convert/file',
      'http://docling:5001/v1/convert/file',
    ]);
  });

  test('refuses other projects, traversal, absolute paths and URLs without calling docling', async () => {
    const refused = [
      path.join(otherUploads, NAME),
      `${myContainerDir}/../${NAME}`,
      'artifacts/../x',
      '/etc/hostname',
      'https://example.com/a.pdf',
      'http://docling:5001/v1/convert/source',
    ];
    for (const p of refused) {
      await expect(run({ path: p })).rejects.toThrow(/^Error: /);
    }
    expect(fetchCalls).toEqual([]);
  });

  test('reports a missing file and a missing permission', async () => {
    await expect(run({ path: 'artifacts/nope.pdf' })).rejects.toThrow('not found');
    await expect(
      run({ path: 'artifacts/sub/r.docx' }, ctx(mine, { [mine]: [] })),
    ).rejects.toThrow('Unauthorized');
    expect(fetchCalls).toEqual([]);
  });

  test('writes a long result to artifacts/converted and returns the head and the path', async () => {
    markdown = 'x'.repeat(MAX_INLINE_CHARS + 500);
    const out = (await run({ path: 'artifacts/sub/r.docx' })) as string;
    expect(out.startsWith('x'.repeat(MAX_INLINE_CHARS))).toBe(true);
    const match = /saved to (artifacts\/converted\/r-[0-9a-f]{8}\.md)/.exec(out);
    expect(match).not.toBeNull();
    const saved = path.join(
      groupArtifactsDir(mine),
      match![1].slice('artifacts/'.length),
    );
    expect(fs.readFileSync(saved, 'utf8')).toBe(markdown);
  });

  test('turns a docling failure into an error result', async () => {
    fail = true;
    await expect(run({ path: 'artifacts/sub/r.docx' })).rejects.toThrow(
      'the conversion failed (docling-serve answered HTTP 500)',
    );
    expect((await run({ path: 'artifacts/sub/r.docx' }, ctx()).catch((e) => e)).message).not.toContain('boom');
  });
});

describe('docling module', () => {
  test('is enabled only with ENABLE_DOCLING=true and DOCLING_URL', () => {
    delete process.env.ENABLE_DOCLING;
    expect(doclingModule.isEnabled()).toBe(false);
    process.env.ENABLE_DOCLING = 'true';
    expect(doclingModule.isEnabled()).toBe(true);
    delete process.env.DOCLING_URL;
    expect(doclingModule.isEnabled()).toBe(false);
  });

  test('registers the converter and the documents toolset on init, clears both on shutdown', async () => {
    registerModule(doclingModule);
    expect(getDocumentConverter()).toBeNull();
    expect(TOOLSET_MODULES.documents).toEqual([]);

    await doclingModule.init!();
    expect(getDocumentConverter()).not.toBeNull();
    expect(TOOLSET_MODULES.documents.map((t) => t.name)).toEqual(['convert_document']);

    await doclingModule.shutdown!();
    expect(getDocumentConverter()).toBeNull();
    expect(TOOLSET_MODULES.documents).toEqual([]);
  });
});
