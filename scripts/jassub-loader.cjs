/**
 * JASSUB's worker imports its wasm glue from a URL it is given at run time.
 * Its compiled code hides that import's ignore comment inside a helper call,
 * so Turbopack replaces the import with an error. Put the comment where
 * Turbopack reads it. Used by the turbopack rule in next.config.ts.
 */
const RUNTIME_IMPORT = /import\(__rewriteRelativeImportExtension\([^)]*?data\.wasmWorkerUrl\)\)/

module.exports = function jassubLoader(source) {
  if (!RUNTIME_IMPORT.test(source)) throw new Error("jassub's worker changed: update scripts/jassub-loader.cjs")
  return source.replace(RUNTIME_IMPORT, "import(/* turbopackIgnore: true */ data.wasmWorkerUrl)")
}
