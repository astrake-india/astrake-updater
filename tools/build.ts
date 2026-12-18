import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
for (const ws of ['packages/updater', 'packages/mcp']) {
  console.log(`\n[build] Building ${ws}...`);
  const proc = Bun.spawn([process.execPath, 'run', 'build'], {
    cwd: resolve(ROOT, ws),
    stdout: 'inherit',
    stderr: 'inherit',
  });
  const code = await proc.exited;
  if (code !== 0) process.exit(code);
}
console.log('\nAll workspaces built successfully.');
