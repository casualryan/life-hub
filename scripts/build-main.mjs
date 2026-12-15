import { build } from "esbuild";

await build({
  entryPoints: { main: "src/main/main.ts", preload: "src/main/preload.ts" },
  outdir: "dist-electron",
  outExtension: { ".js": ".cjs" },
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron", "koffi"], // koffi carries a native library, so it is loaded from node_modules at run time
  sourcemap: true,
});
