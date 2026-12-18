import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateEd25519KeyPair, packPatchBundle } from '@astrake/updater';
import { createStarterOtaClient } from '../src/index';

describe('@astrake-updater/starter', () => {
  test('offline patch verification and atomic apply flow', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'astrake-upd-starter-'));
    try {
      const kp = generateEd25519KeyPair();
      const client = createStarterOtaClient(dir, kp.publicKeyHex);
      const packed = packPatchBundle({
        patchId: 'starter-0.1.1',
        productCode: 'starter',
        version: '0.1.1',
        baseVersionMin: '0.1.0',
        tier: 'hot-patch',
        channel: 'stable',
        files: [{ relativePath: 'ui/app.txt', content: Buffer.from('updated', 'utf8') }],
        privateKey: kp.privateKey,
      });
      client.stageFromBytes(packed.bundleBuffer);
      const res = await client.applyStagedUpdate();
      expect(res.applied.version).toBe('0.1.1');
      expect(readFileSync(join(client.getCurrentOverlayDir(), 'ui/app.txt'), 'utf8')).toBe('updated');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
