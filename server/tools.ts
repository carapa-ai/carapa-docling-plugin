import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ToolDefinition } from '../../../src/modules/host/toolsets.js';
import { hasPermission } from '../../../src/modules/host/mcp-auth.js';
import { readProjectFile } from '../../../src/modules/host/project-files.js';
import { writeArtifactFile } from '../../../src/modules/host/artifacts.js';
import { logger } from '../../../src/modules/host/logger.js';
import { convertWithDocling, DoclingError } from './converter.js';
import { doclingTimeoutMs, MAX_INPUT_BYTES } from './settings.js';

export const CONVERT_PERMISSION = 'docling:convert';

/** Markdown returned inline; longer text is written to an artifact. */
export const MAX_INLINE_CHARS = 30_000;

/** Slack on top of the conversion deadline so the tool's own error wins. */
const TOOL_TIMEOUT_SLACK_MS = 10_000;

const MAX_NAME_CHARS = 60;

/** File name stem safe for an artifact path. */
function safeStem(name: string): string {
  const stem = name
    .replace(/\.[^.]*$/, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, MAX_NAME_CHARS);
  return stem || 'document';
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  html: 'text/html',
  htm: 'text/html',
  md: 'text/markdown',
  csv: 'text/csv',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  tif: 'image/tiff',
  tiff: 'image/tiff',
};

function mimetypeFor(name: string): string | undefined {
  return MIME_BY_EXT[name.split('.').pop()?.toLowerCase() ?? ''];
}

const FAILURE_REASON: Record<string, string> = {
  refused:
    'path refused. Give an upload path exactly as shown in [Attached files] or `artifacts/<relative path>` of this project.',
  not_found: 'file not found.',
  too_large: `file is larger than ${MAX_INPUT_BYTES / (1024 * 1024)} MB.`,
};

export function createConvertDocumentTool(): ToolDefinition {
  return {
    name: 'convert_document',
    description:
      'Convert a document of this project (PDF, Word, PowerPoint, Excel, HTML, image, ...) to Markdown with docling. `path` is an upload path exactly as shown in [Attached files] or `artifacts/<relative path>`; URLs and other projects\' files are refused. Returns up to ' +
      `${MAX_INLINE_CHARS} characters inline; a longer result is saved to artifacts/converted/ and its path is returned with the beginning. OCR is off by default: set ocr=true only for scanned pages or images (slower).`,
    inputSchema: {
      path: z
        .string()
        .min(1)
        .max(1024)
        .describe(
          'Upload path as shown in [Attached files], or artifacts/<relative path>.',
        ),
      ocr: z
        .boolean()
        .optional()
        .describe('Run OCR on scanned pages and images (default false).'),
    },
    requiredPermissions: [CONVERT_PERMISSION],
    mcpTimeoutMs: doclingTimeoutMs() + TOOL_TIMEOUT_SLACK_MS,
    handler: async (args, _deps, ctx) => {
      if (!hasPermission(ctx.permissions, ctx.group_folder, CONVERT_PERMISSION)) {
        throw new Error(
          `Unauthorized: missing "${CONVERT_PERMISSION}" permission for project "${ctx.group_folder}"`,
        );
      }
      const filePath = args?.path;
      if (typeof filePath !== 'string' || /^[a-z][a-z0-9+.-]*:\/\//i.test(filePath)) {
        throw new Error(
          'Error: only files of this project can be converted, not URLs. ' +
            FAILURE_REASON.refused,
        );
      }

      const file = await readProjectFile(
        ctx.group_folder,
        filePath,
        MAX_INPUT_BYTES,
      );
      if (!file.ok) throw new Error(`Error: ${FAILURE_REASON[file.reason]}`);

      const timeout = AbortSignal.timeout(doclingTimeoutMs());
      const signal = ctx.signal
        ? AbortSignal.any([ctx.signal, timeout])
        : timeout;
      let markdown: string;
      try {
        ({ markdown } = await convertWithDocling(
          {
            buffer: file.data,
            filename: file.name,
            mimetype: mimetypeFor(file.name),
          },
          { ocr: args?.ocr === true, signal },
        ));
      } catch (err) {
        if (err instanceof DoclingError) {
          logger.warn(
            { group_folder: ctx.group_folder, kind: err.kind },
            'convert_document failed',
          );
          const prefix =
            err.kind === 'unavailable'
              ? 'Error: the document converter is unavailable'
              : err.kind === 'timeout'
                ? 'Error: the conversion timed out'
                : 'Error: the conversion failed';
          throw new Error(`${prefix} (${err.message}).`);
        }
        throw err;
      }

      if (markdown.length <= MAX_INLINE_CHARS) return markdown;

      const sha = createHash('sha256').update(markdown).digest('hex').slice(0, 8);
      const written = await writeArtifactFile(
        ctx.group_folder,
        `converted/${safeStem(file.name)}-${sha}.md`,
        Buffer.from(markdown, 'utf8'),
        { mimetype: 'text/markdown', source: 'agent' },
      );
      return (
        `${markdown.slice(0, MAX_INLINE_CHARS)}\n\n` +
        `[Truncated: ${markdown.length} characters in total. Full Markdown saved to artifacts/${written.relPath}]`
      );
    },
  };
}
