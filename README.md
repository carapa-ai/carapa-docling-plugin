# Carapa Docling Plugin

Document conversion for [CarapaBoard](https://github.com/carapa-ai/carapa-board) with a [docling-serve](https://github.com/docling-project/docling-serve) sidecar. While enabled it:

- registers the board's document converter, so PDF, Word, PowerPoint, Excel, HTML and image attachments and knowledge documents are converted to Markdown;
- gives agents the MCP tool `convert_document` (toolset `documents`, active by default while the plugin is enabled, agent permission `docling:convert`).

`convert_document` takes `path` (an upload path exactly as shown in `[Attached files]`, or `artifacts/<relative path>` of the agent's own project) and an optional `ocr` (boolean, default false). The board reads the file itself, sends the bytes to docling-serve and returns up to 30,000 characters of Markdown. A longer result is written to `artifacts/converted/<name>-<hash>.md` of the project and the tool returns the beginning of the text plus that path. Errors (refused path, file over 50 MB, converter unavailable, conversion failed or timed out) are tool errors.

## Install

The published CarapaBoard image (`carapaai/carapa-board`, from 0.2.0) already contains this plugin. It stays off until you set the key and start the board with the Compose overlay `docker-compose.docling.yml` from this repository (below). You need the rest of this repository only when you build the board from source or change the plugin.

In a [CarapaBoard](https://github.com/carapa-ai/carapa-board) checkout, clone a plugin release that works with your board version (see [Compatibility](#compatibility)) as `plugins/docling` (the directory name must be `docling`):

```bash
cd carapa-board
git clone --branch v0.1.0 https://github.com/carapa-ai/carapa-docling-plugin.git plugins/docling
```

Set a shared key in the board's `.env`, then start the board with the Compose overlay and rebuild the image (`./build.sh`), or restart in host mode:

```bash
echo "DOCLING_API_KEY=$(openssl rand -hex 32)" >> .env
docker compose -f docker-compose.yml -f plugins/docling/docker-compose.docling.yml up -d
```

The overlay starts the `docling` service (`quay.io/docling-project/docling-serve-cpu`, pinned to a release tag, about 4.4 GB with the model weights) and sets `ENABLE_DOCLING`, `DOCLING_URL` and `DOCLING_API_KEY` on `carapa-board`. In host mode set those variables yourself and point `DOCLING_URL` at a docling-serve you run.

## Environment variables

Board (read at runtime):

| Variable                | Default | Meaning                                                             |
| ----------------------- | ------- | ------------------------------------------------------------------- |
| `ENABLE_DOCLING`        | unset   | `true` switches the plugin on; any other value leaves it off        |
| `DOCLING_URL`           | unset   | Base URL of docling-serve (overlay: `http://docling:5001`); required |
| `DOCLING_API_KEY`       | unset   | Sent as `X-Api-Key` when set                                        |
| `DOCLING_TIMEOUT_MS`    | `120000` | Deadline of one conversion                                          |

Overlay (Compose, all optional except the key):

| Variable                 | Default                                               | Meaning                                         |
| ------------------------ | ----------------------------------------------------- | ----------------------------------------------- |
| `DOCLING_API_KEY`        | required                                              | Shared secret; also `DOCLING_SERVE_API_KEY`     |
| `DOCLING_IMAGE`          | `quay.io/docling-project/docling-serve-cpu:v1.41.0`   | Image to run                                    |
| `DOCLING_MAX_NUM_PAGES`  | `300`                                                 | `DOCLING_SERVE_MAX_NUM_PAGES`                   |
| `DOCLING_MAX_FILE_SIZE`  | `52428800`                                            | `DOCLING_SERVE_MAX_FILE_SIZE` in bytes (50 MB)  |
| `DOCLING_MEM_LIMIT`      | `6g`                                                  | Container memory limit                          |
| `DOCLING_CPUS`           | `4.0`                                                 | Container CPU limit                             |
| `DOCLING_TMPFS_SIZE`     | `2G`                                                  | Size of the scratch and cache tmpfs             |

The board refuses files over 50 MB before it sends them.

## Security model

- **The board is the only client.** The `docling` service is on its own Compose network with `internal: true`, joined only by `docling` and `carapa-board`: no internet, no sandbox network. Agents have no route to it and use the MCP tool.
- **File bytes only.** The tool has no URL parameter, and the plugin only calls `POST /v1/convert/file`. It never calls `/v1/convert/source` or sends `http_sources`, because docling-serve would fetch such URLs itself from inside its network (SSRF). A URL as `path` is refused before any request.
- **Own project only.** The file is read through the board's project file reader: an own upload or an own `artifacts/` file. Other projects' files, `..`, absolute paths outside the project and links are refused.
- **Hardened sidecar.** Callbacks, remote services, the UI and the API docs are off; only the `standard` pipeline is allowed; page and file size are capped; the API key is required on every request and comes from `.env`, never from the file. The container runs non-root with `cap_drop: [ALL]`, `no-new-privileges`, a read-only root filesystem (scratch and caches on tmpfs) and memory, CPU and process limits. gVisor (`runtime: runsc`) is left as a commented option in the overlay: torch under gVisor is unverified.
- **No response bodies in agent text.** A failed request gives a short reason (HTTP status or docling's first error line, at most 200 characters).

## OCR

OCR is off by default: the plugin sends `do_ocr=false` explicitly, because docling-serve itself defaults to true. An agent opts in per call with `ocr: true`, which is slower and only needed for scanned pages and images. The board's own attachment and knowledge conversions run without OCR unless the core caller asks for it.

## Limits

- **Remote boxes.** The board reads its own replica of a project's folder. A file an agent has just written to `artifacts/` on a remote box may not be visible to `convert_document` until it is replicated; the tool then reports the file as not found. Uploads are not affected.
- The first conversion after a start can be slow while the models load.

## Compatibility

The plugin has its own version, in the `VERSION` file; each release is tagged `v<version>` in this repository. It is compiled into the board and uses the board's plugin interface (`CarapaModule`, `src/modules/host/`), which can change between minor board versions while the board is 0.x. It needs a board that has the document converter hook (`src/modules/host/document-converter.ts`) and the project file reader (`src/modules/host/project-files.ts`).

| Plugin | CarapaBoard |
| ------ | ----------- |
| 0.1.x  | 0.2.x       |

## Development

```bash
LOG_LEVEL=silent bun test plugins/docling/server
```

The tests stub `fetch`; a live conversion needs the docling-serve image and is an operator check.

## License

Copyright (c) 2026 Regun Software SRL

This plugin is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE).

**Personal / self-hosted use** — free and unrestricted.

**Enterprise / commercial use** — requires a separate commercial license. Contact **hello@carapa.ai** for pricing and terms.
