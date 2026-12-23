import { chmod, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const manifest = JSON.parse(await readFile("package.json", "utf8"));
await build({
  entryPoints: ["src/bin.ts"],
  outfile: "dist/hoox.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: true,
  define: { HOOX_CLI_VERSION: JSON.stringify(manifest.version) },
  banner: {
    js: 'import { createRequire as createBundleRequire } from "node:module"; const require = createBundleRequire(import.meta.url);',
  },
});
await chmod("dist/hoox.js", 0o755);
const licenses = await Promise.all(
  [
    ["@sinclair/typebox", "../../protocol/node_modules/@sinclair/typebox/license"],
    ["yaml", "../../protocol/node_modules/yaml/LICENSE"],
  ].map(
    async ([name, path]) => `${name}\n\n${await readFile(new URL(path, import.meta.url), "utf8")}`,
  ),
);
await writeFile("dist/THIRD_PARTY_LICENSES", licenses.join("\n\n---\n\n"));
await writeFile(
  "dist/LICENSE",
  await readFile(new URL("../../../../LICENSE", import.meta.url), "utf8"),
);
await writeFile("dist/README.md", await readFile("README.md", "utf8"));
await writeFile("dist/NOTICE", await readFile("NOTICE", "utf8"));
const { repository, bugs } = JSON.parse(
  await readFile(new URL("../../../../package.json", import.meta.url), "utf8"),
);
await writeFile(
  "dist/package.json",
  `${JSON.stringify(
    {
      name: "@hooxing/hoox-cli",
      version: manifest.version,
      description: manifest.description,
      license: manifest.license,
      type: "module",
      engines: manifest.engines,
      repository: { ...repository, directory: "runtime-ts/packages/cli" },
      homepage: "https://github.com/hooxing/hoox/blob/main/docs/reference/cli.md",
      bugs,
      bin: { hoox: "hoox.js" },
      files: ["hoox.js", "hoox.js.map", "LICENSE", "NOTICE", "THIRD_PARTY_LICENSES"],
      publishConfig: { access: "public" },
    },
    null,
    2,
  )}\n`,
);
