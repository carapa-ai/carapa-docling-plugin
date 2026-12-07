/**
 * Docling module — document-to-Markdown conversion through a docling-serve sidecar.
 *
 * Opt-in: `ENABLE_DOCLING=true` and `DOCLING_URL`. While enabled it registers
 * the core document converter (used for attachments and knowledge ingestion)
 * and the `convert_document` agent tool (toolset `documents`). The board is
 * the only client of docling-serve; agents never reach it.
 */
import type { CarapaModule } from '../../../src/modules/types.js';
import {
  setDocumentConverter,
  type DocumentConverter,
} from '../../../src/modules/host/document-converter.js';
import { TOOLSET_MODULES } from '../../../src/modules/host/toolsets.js';
import { convertWithDocling } from './converter.js';
import { isDoclingEnabled } from './settings.js';
import { CONVERT_PERMISSION, createConvertDocumentTool } from './tools.js';

const doclingModule: CarapaModule = {
  name: 'docling',

  toolsets: [{ name: 'documents', defaultActive: true }],
  agentPermissions: [CONVERT_PERMISSION],

  isEnabled() {
    return isDoclingEnabled();
  },

  async init() {
    const converter: DocumentConverter = convertWithDocling;
    setDocumentConverter(converter);
    TOOLSET_MODULES.documents = [createConvertDocumentTool()];
  },

  async shutdown() {
    setDocumentConverter(null);
    TOOLSET_MODULES.documents = [];
  },
};

export default doclingModule;
