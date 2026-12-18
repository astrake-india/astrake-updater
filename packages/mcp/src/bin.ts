#!/usr/bin/env bun
import { startUpdaterMcpStdio } from './index';

startUpdaterMcpStdio().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
