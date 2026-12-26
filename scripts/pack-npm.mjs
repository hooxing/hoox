import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const packages = join(root, "runtime-ts/packages");
const vendor = join(root, "runtime-ts/vendor/deepseek-markdown");
const destination = resolve(process.argv[2] ?? ".tmp/npm-tarballs");
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const { repository, bugs } = await json(join(root, "package.json"));
const sdk = await json(join(packages, "sdk/package.json"));
const ui = await json(join(packages, "chat-ui/package.json"));

execFileSync("corepack", ["pnpm", "--filter", "@hoox/chat-ui...", "build"], {
  cwd: root,
  stdio: "inherit",
});
await mkdir(destination, { recursive: true });
const staging = await mkdtemp(join(tmpdir(), "hoox-npm-pack-"));
try {
  for (const [directory, source, reference] of [
    ["sdk", sdk, "sdk-typescript"],
    ["chat-ui", ui, "chat-embed"],
  ]) {
    const workspace = join(packages, directory);
    const stage = join(staging, directory);
    const files = ["README.md", "LICENSE", "NOTICE"];
    await mkdir(join(stage, "dist"), { recursive: true });
    await copyFile(join(workspace, "README.md"), join(stage, "README.md"));
    await copyFile(join(root, "LICENSE"), join(stage, "LICENSE"));
    const [notice] = (await readFile(join(root, "NOTICE"), "utf8")).split(/\r?\n\r?\n/u, 1);
    await writeFile(join(stage, "NOTICE"), `${notice}\n`);

    for (const name of await readdir(join(workspace, "src"))) {
      if (!/^[\w.-]+\.tsx?$/u.test(name) || /\.(?:test|spec|d)\.tsx?$/u.test(name)) continue;
      for (const suffix of [".js", ".d.ts"]) {
        const path = `dist/${basename(name).replace(/\.tsx?$/u, suffix)}`;
        await writeFile(join(stage, path), await portableOutput(join(workspace, path)));
        files.push(path);
      }
    }

    const exports = Object.fromEntries(
      Object.entries(source.exports).map(([entry, target]) => [
        entry,
        typeof target === "string" ? target : { types: target.types, import: target.default },
      ]),
    );
    let dependencies;
    let peerDependencies;
    if (directory === "sdk") {
      exports["./verify"] = { node: exports["./verify"] };
      await copyFile(join(workspace, "CHANGELOG.md"), join(stage, "CHANGELOG.md"));
      files.push("CHANGELOG.md");
    } else {
      const {
        "@hoox/sdk": sdkWorkspace,
        "@hoox/vendor-deepseek-markdown": parser,
        ...rest
      } = source.dependencies;
      assert.equal(sdkWorkspace, "workspace:*");
      assert.equal(parser, "workspace:*");
      dependencies = { ...rest, "@types/mdast": source.devDependencies["@types/mdast"] };
      peerDependencies = {
        "@hooxing/sdk": sdk.version,
        react: `^${source.peerDependencies.react}`,
        "react-dom": `^${source.peerDependencies["react-dom"]}`,
      };
      for (const suffix of [".js", ".d.ts"]) {
        const path = `dist/incremental${suffix}`;
        await writeFile(join(stage, path), await portableOutput(join(vendor, path)));
        files.push(path);
      }
      await copyFile(join(vendor, "LICENSE"), join(stage, "LICENSE.deepseek-markdown"));
      await writeFile(
        join(stage, "NOTICE"),
        `${notice}\n\nIncludes the DeepSeek incremental Markdown parser (MIT); see LICENSE.deepseek-markdown.\n`,
      );
      const theme = await readFile(join(packages, "ui-theme/theme.css"), "utf8");
      const tokens = theme.match(/^:root\s*\{([^{}]+)\}/u)?.[1];
      assert.ok(tokens, "无法读取聊天样式所需的默认主题 Token");
      const styles = await readFile(join(workspace, "styles.css"), "utf8");
      await writeFile(join(stage, "styles.css"), `:where(.hoox-chat) {${tokens}}\n${styles}`);
      await writeFile(join(stage, "styles.css.d.ts"), "export {};\n");
      exports["./styles.css"] = { types: "./styles.css.d.ts", default: "./styles.css" };
      files.push("styles.css", "styles.css.d.ts", "LICENSE.deepseek-markdown");
    }

    const manifest = {
      name: `@hooxing/${directory}`,
      version: source.version,
      description: source.description,
      license: source.license,
      type: "module",
      engines: source.engines,
      repository: { ...repository, directory: `runtime-ts/packages/${directory}` },
      homepage: `https://github.com/hooxing/hoox/blob/main/docs/reference/${reference}.md`,
      bugs,
      keywords: source.keywords,
      files,
      exports,
      dependencies,
      peerDependencies,
      publishConfig: { access: "public", registry: "https://registry.npmjs.org/" },
    };
    assert.doesNotMatch(JSON.stringify(manifest), /workspace:|"@hoox\//u);
    await writeFile(join(stage, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const [packed] = JSON.parse(
      execFileSync(
        "npm",
        [
          "--userconfig",
          devNull,
          "--globalconfig",
          join(staging, "unused-npmrc"),
          "pack",
          "--json",
          "--ignore-scripts",
          "--pack-destination",
          destination,
        ],
        { cwd: stage, encoding: "utf8" },
      ),
    );
    assert.deepEqual(
      packed.files.map(({ path }) => path).sort(),
      [...files, "package.json"].sort(),
    );
    console.log(join(destination, packed.filename));
  }
} finally {
  await rm(staging, { recursive: true, force: true });
}

async function portableOutput(path) {
  const text = await readFile(path, "utf8");
  return text
    .replace(/\n\/\/# sourceMappingURL=[^\r\n]+\s*$/u, "\n")
    .replaceAll("@hoox/sdk", "@hooxing/sdk")
    .replaceAll('"@hoox/vendor-deepseek-markdown"', '"./incremental.js"');
}
