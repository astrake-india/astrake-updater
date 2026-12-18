import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ProductUpdaterManifestSchema,
  defineProductUpdaterManifest,
  runUpdaterDoctor,
  scaffoldUpdaterFiles,
  verifyLiveRelease,
  type ArtifactKind,
  type UpdateChannel,
} from '@astrake/updater';
import { z } from 'zod';

export const UPDATER_MCP_VERSION = '0.2.0';

export function assertSafeDevPath(rawPath: string): string {
  const norm = rawPath.replace(/\\/g, '/').toLowerCase();
  if (
    norm.endsWith('.key.enc') ||
    norm.endsWith('.pem') ||
    norm.endsWith('.p12') ||
    norm.endsWith('.pfx') ||
    norm.includes('-ota-passphrase')
  ) {
    throw new Error(
      'SECURITY_BLOCKED: @astrake/updater-mcp strictly refuses access to private signing keys or passphrases.',
    );
  }
  return resolve(rawPath);
}

function resolveDocsText(kind: 'summary' | 'full'): string {
  const file = kind === 'summary' ? 'llms.txt' : 'llms-full.txt';
  const candidates = [
    resolve(import.meta.dir, '../../', file),
    resolve(import.meta.dir, '../../../', file),
    join(process.cwd(), 'node_modules/@astrake/updater', file),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return readFileSync(p, 'utf8');
  }
  return `Documentation file ${file} not found in local bundle.`;
}

export function createUpdaterMcpServer(): McpServer {
  const server = new McpServer({
    name: 'astrake-updater-mcp',
    version: UPDATER_MCP_VERSION,
  });

  server.tool(
    'get_contract_docs',
    'Read verified @astrake/updater and astrake-tauri-updater API contracts (llms.txt or llms-full.txt).',
    { detail: z.enum(['summary', 'full']).default('summary') },
    async ({ detail }) => ({
      content: [{ type: 'text', text: resolveDocsText(detail) }],
    }),
  );

  server.tool(
    'validate_updater_manifest',
    'Validate an astrake.updater.json string against ProductUpdaterManifestSchema.',
    { manifestJson: z.string() },
    async ({ manifestJson }) => {
      const res = ProductUpdaterManifestSchema.safeParse(JSON.parse(manifestJson));
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              res.success
                ? { ok: true, manifest: defineProductUpdaterManifest(res.data) }
                : { ok: false, issues: res.error.issues },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.tool(
    'scaffold_updater_files',
    'Scaffold astrake.updater.json and TS OtaClient wrapper into a product repository.',
    {
      targetDir: z.string(),
      productCode: z.string(),
      displayName: z.string().optional(),
      artifacts: z
        .array(
          z.enum(['tauri-desktop', 'delta-patch', 'firmware', 'server-installer', 'model-pack']),
        )
        .optional(),
    },
    async ({ targetDir, productCode, displayName, artifacts }) => {
      const safeDir = assertSafeDevPath(targetDir);
      const res = scaffoldUpdaterFiles({
        targetDir: safeDir,
        productCode,
        displayName,
        artifacts: artifacts as ArtifactKind[] | undefined,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, ...res }, null, 2) }],
      };
    },
  );

  server.tool(
    'run_updater_doctor',
    'Audit a product repository for updater manifest validity, Tauri v2 config, crypto self-test, and secret leaks.',
    { targetDir: z.string(), manifestPath: z.string().optional() },
    async ({ targetDir, manifestPath }) => {
      const safeDir = assertSafeDevPath(targetDir);
      const safeManifest = manifestPath ? assertSafeDevPath(manifestPath) : undefined;
      const report = runUpdaterDoctor({ targetDir: safeDir, manifestPath: safeManifest });
      return {
        content: [{ type: 'text', text: JSON.stringify(report, null, 2) }],
      };
    },
  );

  server.tool(
    'inspect_live_channel',
    'Read-only inspection and Ed25519 signature verification of a live static release channel.',
    {
      manifestJson: z.string(),
      channel: z.enum(['stable', 'beta', 'hotfix']).default('stable'),
      fullSha256: z.boolean().default(false),
    },
    async ({ manifestJson, channel, fullSha256 }) => {
      const manifest = defineProductUpdaterManifest(JSON.parse(manifestJson) as never);
      const report = await verifyLiveRelease({
        manifest,
        channel: channel as UpdateChannel,
        fullSha256,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(report, null, 2) }],
      };
    },
  );

  return server;
}

export async function startUpdaterMcpStdio(): Promise<void> {
  const server = createUpdaterMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
