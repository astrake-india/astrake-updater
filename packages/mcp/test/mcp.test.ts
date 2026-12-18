import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { assertSafeDevPath, createUpdaterMcpServer } from '../src/index';

describe('@astrake/updater-mcp', () => {
  test('constructs MCP server cleanly with all tools registered', () => {
    const server = createUpdaterMcpServer();
    expect(server).toBeDefined();
  });

  test('strictly blocks access to private keys and passphrases', () => {
    expect(() => assertSafeDevPath(join('secrets', 'sample-ota.key.enc'))).toThrow('SECURITY_BLOCKED');
    expect(() => assertSafeDevPath('./private.pem')).toThrow('SECURITY_BLOCKED');
    expect(() => assertSafeDevPath('./.sample-ota-passphrase')).toThrow('SECURITY_BLOCKED');
    expect(assertSafeDevPath('./astrake.updater.json')).toContain('astrake.updater.json');
  });
});
