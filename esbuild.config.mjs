import esbuild from "esbuild";
import {builtinModules} from "node:module";

const prod = process.argv[2] === "production";

const context = await esbuild.context({
  banner: {js: "/* Obsidoc — fichier généré par esbuild. Sources : dossier src/ du dépôt. */"},
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", ...builtinModules],
  format: "cjs",
  target: "es2022",
  loader: {".woff2": "base64", ".css": "text"},
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  minify: prod,
  outfile: "main.js",
});

if (prod) {
  await context.rebuild();
  await context.dispose();
} else {
  await context.watch();
}
