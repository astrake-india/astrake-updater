import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import {
  DesktopChannelManifestSchema,
  FirmwareChannelManifestSchema,
  MobileChannelManifestSchema,
  PatchChannelManifestSchema,
  PatchManifestSchema,
  ProductUpdaterManifestSchema,
  PublicDownloadsCatalogSchema,
  ServerChannelManifestSchema,
} from '../packages/updater/src/manifest';

const ROOT = resolve(import.meta.dir, '..');
const SCHEMAS_DIR = join(ROOT, 'packages', 'updater', 'schemas');

function main(): void {
  mkdirSync(SCHEMAS_DIR, { recursive: true });
  writeFileSync(
    join(SCHEMAS_DIR, 'product-updater.schema.json'),
    `${JSON.stringify(z.toJSONSchema(ProductUpdaterManifestSchema), null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    join(SCHEMAS_DIR, 'channel-manifest.schema.json'),
    `${JSON.stringify(
      {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        oneOf: [
          z.toJSONSchema(DesktopChannelManifestSchema),
          z.toJSONSchema(PatchChannelManifestSchema),
          z.toJSONSchema(FirmwareChannelManifestSchema),
          z.toJSONSchema(ServerChannelManifestSchema),
          z.toJSONSchema(MobileChannelManifestSchema),
        ],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  writeFileSync(
    join(SCHEMAS_DIR, 'patch-manifest.schema.json'),
    `${JSON.stringify(z.toJSONSchema(PatchManifestSchema), null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    join(SCHEMAS_DIR, 'public-downloads-catalog.schema.json'),
    `${JSON.stringify(z.toJSONSchema(PublicDownloadsCatalogSchema), null, 2)}\n`,
    'utf8',
  );
  console.log(`Emitted updater JSON schemas into ${SCHEMAS_DIR}`);
}

main();
