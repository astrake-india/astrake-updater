# Core Rules (`@astrake/updater`)
- Keep `packages/updater` 100% product-agnostic (`ProductUpdaterManifest` drives endpoints, domain prefixes, and artifact kinds).
- Never replace atomic `swapDirAtomic` with naive `rmSync + cpSync`.
- Always re-run `bun run emit-schemas && bun run gen-llms` after changing public exports or Zod schemas.
