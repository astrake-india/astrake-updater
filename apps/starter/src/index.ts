import { OtaClient, defineProductUpdaterManifest } from '@astrake/updater';
import rawManifest from '../astrake.updater.json';

export function createStarterOtaClient(dataDir: string, pubkeyOverride?: string) {
  const manifest = defineProductUpdaterManifest({
    ...(rawManifest as any),
    ...(pubkeyOverride ? { otaPublicKeyHex: pubkeyOverride } : {}),
  });
  return new OtaClient({
    manifest,
    dataDir,
    currentVersion: '0.1.0',
  });
}
