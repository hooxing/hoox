// PostgreSQL 集成测试套件清单的校验与执行。
// 清单是 CI 选用例的唯一事实源：每个 tests/integration/*.integration.test.ts 必须恰好属于一个套件或一条延期记录；
// 执行后按 JSON 报告核对每个声明的文件与用例确实运行且通过，避免改名、跳过或零执行被当作成功。
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const integrationDirectory = "tests/integration";
const manifestPath = join(repositoryRoot, integrationDirectory, "suites.json");
const reportDirectory = join(repositoryRoot, ".tmp", "integration-suites");
const integrationFilePattern = /\.integration\.test\.ts$/u;
const deferredPlacements = new Set(["nightly", "pr-extended"]);

// 用例标题按完整名称的结尾精确匹配，避免子串命中其他套件的用例。
export function titlePattern(titles) {
  const alternatives = titles.map((title) => title.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&"));
  return `(^|\\s)(${alternatives.join("|")})$`;
}

export function validateManifest(manifest) {
  const problems = [];
  if (!Array.isArray(manifest?.suites) || manifest.suites.length === 0) {
    return ["suites 必须是非空数组"];
  }
  const ids = new Set();
  // 同一用例只能属于一个套件，否则同一数据库夹具会被重复执行，结果也无法判断归属。
  const selectionOwners = new Map();
  for (const suite of manifest.suites) {
    if (typeof suite.id !== "string" || !/^[a-z0-9-]+$/u.test(suite.id)) {
      problems.push(`套件 id 无效：${JSON.stringify(suite.id)}`);
      continue;
    }
    if (ids.has(suite.id)) problems.push(`套件 id 重复：${suite.id}`);
    ids.add(suite.id);
    if (typeof suite.job !== "string" || suite.job.length === 0) {
      problems.push(`${suite.id} 缺少所属 CI job`);
    }
    if (!Array.isArray(suite.files) || suite.files.length === 0) {
      problems.push(`${suite.id} 必须至少声明一个文件`);
      continue;
    }
    // 同一套件要么整文件执行，要么全部按标题精确选择；混用会让 -t 过滤误伤整文件条目。
    const titleBased = suite.files.map((entry) => Array.isArray(entry.tests));
    if (titleBased.some(Boolean) && !titleBased.every(Boolean)) {
      problems.push(`${suite.id} 不能同时包含整文件与按标题选择的条目`);
    }
    for (const entry of suite.files) {
      if (typeof entry.file !== "string" || !integrationFilePattern.test(entry.file)) {
        problems.push(`${suite.id} 的文件名无效：${JSON.stringify(entry.file)}`);
        continue;
      }
      if (entry.allowSkipped !== undefined) {
        // 允许跳过只用于整文件条目；标题选择时 -t 之外的用例本就不运行。
        if (Array.isArray(entry.tests)) {
          problems.push(`${suite.id} 的 ${entry.file} 标题选择条目不能声明 allowSkipped`);
        } else if (
          !Array.isArray(entry.allowSkipped) ||
          !entry.allowSkipped.every((title) => typeof title === "string")
        ) {
          problems.push(`${suite.id} 的 ${entry.file} allowSkipped 必须是字符串数组`);
        }
      }
      const selections = Array.isArray(entry.tests)
        ? entry.tests.map((title) => `${entry.file}\u0000${title}`)
        : [`${entry.file}\u0000*`];
      if (Array.isArray(entry.tests)) {
        if (entry.tests.length === 0) problems.push(`${suite.id} 的 ${entry.file} 标题列表为空`);
        if (new Set(entry.tests).size !== entry.tests.length) {
          problems.push(`${suite.id} 的 ${entry.file} 标题重复`);
        }
      }
      const wholeFileOwner = selectionOwners.get(`${entry.file}\u0000*`);
      if (wholeFileOwner !== undefined && wholeFileOwner !== suite.id) {
        problems.push(`${entry.file} 同时被整文件归属 ${wholeFileOwner} 与按标题归属 ${suite.id}`);
      }
      for (const selection of selections) {
        const owner = selectionOwners.get(selection);
        if (owner !== undefined && owner !== suite.id) {
          problems.push(`${entry.file} 的用例同时归属 ${owner} 与 ${suite.id}`);
        }
        selectionOwners.set(selection, suite.id);
      }
    }
  }
  for (const deferred of manifest.deferred ?? []) {
    if (typeof deferred.file !== "string" || !integrationFilePattern.test(deferred.file)) {
      problems.push(`延期记录文件名无效：${JSON.stringify(deferred.file)}`);
    }
    if (!deferredPlacements.has(deferred.placement)) {
      problems.push(`${deferred.file} 的归属必须是 ${[...deferredPlacements].join(" 或 ")}`);
    }
    if (typeof deferred.reason !== "string" || deferred.reason.trim().length === 0) {
      problems.push(`${deferred.file} 缺少延期原因`);
    }
  }
  return problems;
}

// 核对清单与磁盘上的集成测试文件：未归属、重复归属、引用不存在的文件都会失败。
export function checkCoverage(manifest, presentFiles) {
  const problems = [...validateManifest(manifest)];
  // 同一文件可以被多个套件按标题分别选择（各自用例已由 validateManifest 保证不重叠）；
  // 整文件归属或延期记录只能有一个归属者。
  const owners = new Map();
  const claim = (file, owner, wholeFile) => {
    if (!owners.has(file)) owners.set(file, []);
    owners.get(file).push({ owner, wholeFile });
  };
  for (const suite of manifest.suites ?? []) {
    for (const entry of suite.files ?? []) claim(entry.file, suite.id, !Array.isArray(entry.tests));
  }
  for (const deferred of manifest.deferred ?? []) {
    claim(deferred.file, `deferred:${deferred.placement}`, true);
  }

  const present = new Set(presentFiles);
  for (const [file, claimants] of owners) {
    if (!present.has(file)) problems.push(`清单引用了不存在的文件：${file}`);
    const wholeClaims = claimants.filter((claimant) => claimant.wholeFile);
    if (wholeClaims.length > 1 || (wholeClaims.length === 1 && claimants.length > 1)) {
      problems.push(
        `${file} 同时被整文件归属：${claimants.map((claimant) => claimant.owner).join("、")}`,
      );
    }
  }
  for (const file of presentFiles) {
    if (!owners.has(file)) {
      problems.push(`${file} 没有归属任何套件或延期记录；请加入 tests/integration/suites.json`);
    }
  }
  return problems;
}

// 按 JSON 报告核对执行结果；失败时只返回用例标题与状态，不包含任何配置值或堆栈。
export function evaluateSuiteReport(suite, report) {
  const problems = [];
  const results = Array.isArray(report?.testResults) ? report.testResults : [];
  for (const entry of suite.files) {
    const suffix = `/${integrationDirectory}/${entry.file}`;
    const fileResults = results.filter((result) =>
      String(result.name ?? "")
        .replaceAll("\\", "/")
        .endsWith(suffix),
    );
    if (fileResults.length === 0) {
      problems.push(`${entry.file} 没有出现在执行报告中`);
      continue;
    }
    const assertions = fileResults.flatMap((result) => result.assertionResults ?? []);
    for (const result of fileResults) {
      if (result.status === "failed" && assertions.length === 0) {
        problems.push(`${entry.file} 在收集或执行阶段失败`);
      }
    }
    if (Array.isArray(entry.tests)) {
      for (const title of entry.tests) {
        const matches = assertions.filter((assertion) => assertion.title === title);
        if (matches.length === 0) {
          problems.push(`${entry.file} 的用例未执行（可能已改名）：${title}`);
        } else if (matches.some((assertion) => assertion.status !== "passed")) {
          problems.push(`${entry.file} 的用例未通过：${title}`);
        }
      }
      continue;
    }
    const passed = assertions.filter((assertion) => assertion.status === "passed").length;
    // 只有清单中显式列出的可选用例（例如需要环境变量开启的计划解释）允许跳过；列出的标题必须真实存在。
    const allowedSkipped = new Set(entry.allowSkipped ?? []);
    for (const title of allowedSkipped) {
      if (!assertions.some((assertion) => assertion.title === title)) {
        problems.push(`${entry.file} 的允许跳过用例不存在（可能已改名）：${title}`);
      }
    }
    const notPassed = assertions.filter(
      (assertion) =>
        assertion.status !== "passed" &&
        !(assertion.status === "skipped" && allowedSkipped.has(assertion.title)),
    );
    for (const assertion of notPassed) {
      problems.push(
        `${entry.file} 存在未通过或被跳过的用例（${assertion.status}）：${assertion.title}`,
      );
    }
    const minimum = entry.minPassed ?? 1;
    if (passed < minimum) {
      problems.push(`${entry.file} 通过用例 ${passed} 个，少于要求的 ${minimum} 个`);
    }
  }
  return problems;
}

export function vitestArguments(suite, reportFile) {
  const files = suite.files.map((entry) => `${integrationDirectory}/${entry.file}`);
  const titleBased = suite.files.every((entry) => Array.isArray(entry.tests));
  const args = [
    "run",
    "--config",
    "vitest.integration.config.ts",
    "--reporter=default",
    "--reporter=json",
    `--outputFile.json=${reportFile}`,
    ...files,
  ];
  if (titleBased) {
    args.push("-t", titlePattern(suite.files.flatMap((entry) => entry.tests)));
  }
  return args;
}

// 按标题选择的文件必须与清单完全一致：文件中新增的用例若未登记，会被静默跳过，因此在这里拦下。
export function checkTitleSelections(manifest, collectedByFile) {
  const problems = [];
  const listed = new Map();
  for (const suite of manifest.suites ?? []) {
    for (const entry of suite.files ?? []) {
      if (!Array.isArray(entry.tests)) continue;
      if (!listed.has(entry.file)) listed.set(entry.file, new Set());
      for (const title of entry.tests) listed.get(entry.file).add(title);
    }
  }
  for (const [file, titles] of listed) {
    const collected = collectedByFile.get(file);
    if (collected === undefined) {
      problems.push(`${file} 没有收集到用例标题，无法核对按标题选择的套件`);
      continue;
    }
    const actual = new Set(collected);
    for (const title of actual) {
      if (!titles.has(title)) {
        problems.push(`${file} 存在未登记的用例（不会被任何套件执行）：${title}`);
      }
    }
    for (const title of titles) {
      if (!actual.has(title))
        problems.push(`${file} 的清单标题在文件中不存在（可能已改名）：${title}`);
    }
  }
  return problems;
}

// Vitest 的用例全名形如 "describe > 子 describe > 标题"；按标题选择时 -t 匹配的是末段标题。
export function leafTitles(listing) {
  return listing.map((entry) =>
    String(entry.name ?? "")
      .split(" > ")
      .at(-1),
  );
}

// 收集标题只需要 Vitest 导入测试模块，不连接任何服务。占位值只存在于收集子进程中，且不是真实凭据。
// 各连接串的用户名必须与对应角色变量一致（测试会校验），因此由角色名生成占位连接串。
const collectionRoles = {
  DATABASE_RUNTIME_ROLE: "collection_runtime",
  DATABASE_MIGRATOR_ROLE: "collection_migrator",
  DATABASE_ADMIN_CONTROL_ROLE: "collection_admin_control",
  DATABASE_SKILL_PUBLISHER_ROLE: "collection_skill_publisher",
  DATABASE_TEAM_COORDINATOR_ROLE: "collection_team_coordinator",
  DATABASE_TRAJECTORY_DIRECTORY_ROLE: "collection_trajectory_directory",
  DATABASE_WEBHOOK_DISPATCHER_ROLE: "collection_webhook_dispatcher",
  DATABASE_WORKER_COORDINATOR_ROLE: "collection_worker_coordinator",
};
const collectionEnvironment = {
  ...collectionRoles,
  DATABASE_SCHEMA: "collection_schema",
  DATABASE_URL: `postgresql://${collectionRoles.DATABASE_RUNTIME_ROLE}@127.0.0.1:1/collection`,
  MIGRATION_DATABASE_URL: `postgresql://${collectionRoles.DATABASE_MIGRATOR_ROLE}@127.0.0.1:1/collection`,
  DATABASE_BOOTSTRAP_URL: "postgresql://collection_bootstrap@127.0.0.1:1/collection",
  DATABASE_WORKER_COORDINATOR_URL: `postgresql://${collectionRoles.DATABASE_WORKER_COORDINATOR_ROLE}@127.0.0.1:1/collection`,
  S3_ENDPOINT: "http://127.0.0.1:1",
  S3_PUBLIC_ENDPOINT: "http://127.0.0.1:1",
  S3_BUCKET: "collection",
  S3_REGION: "us-east-1",
  S3_ACCESS_KEY_ID: "collection",
  S3_SECRET_ACCESS_KEY: "collection",
  S3_FORCE_PATH_STYLE: "true",
};

function collectLeafTitles(file) {
  mkdirSync(reportDirectory, { recursive: true });
  const outFile = join(reportDirectory, `collect-${file.replace(/\.ts$/u, "")}.json`);
  const vitest = join(repositoryRoot, "node_modules", "vitest", "vitest.mjs");
  const child = spawnSync(
    process.execPath,
    [
      vitest,
      "list",
      "--config",
      "vitest.integration.config.ts",
      `--json=${outFile}`,
      `${integrationDirectory}/${file}`,
    ],
    {
      cwd: repositoryRoot,
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, ...collectionEnvironment },
    },
  );
  if (child.status !== 0) {
    // 不输出 stderr：收集阶段的报错可能包含导入路径以外的环境信息。
    return undefined;
  }
  try {
    return leafTitles(JSON.parse(readFileSync(outFile, "utf8")));
  } catch {
    return undefined;
  }
}

function loadManifest() {
  return JSON.parse(readFileSync(manifestPath, "utf8"));
}

function presentIntegrationFiles() {
  return readdirSync(join(repositoryRoot, integrationDirectory))
    .filter((name) => integrationFilePattern.test(name))
    .sort();
}

function runCheck() {
  const manifest = loadManifest();
  const problems = checkCoverage(manifest, presentIntegrationFiles());
  const titleFiles = new Set(
    manifest.suites.flatMap((suite) =>
      suite.files.filter((entry) => Array.isArray(entry.tests)).map((entry) => entry.file),
    ),
  );
  const collected = new Map();
  for (const file of titleFiles) {
    const titles = collectLeafTitles(file);
    if (titles !== undefined) collected.set(file, titles);
  }
  problems.push(...checkTitleSelections(manifest, collected));
  if (problems.length > 0) {
    for (const problem of problems) console.error(`集成套件清单错误：${problem}`);
    return 1;
  }
  console.log(
    `集成套件清单通过：${manifest.suites.length} 个套件，${manifest.deferred?.length ?? 0} 条延期记录，` +
      `${presentIntegrationFiles().length} 个集成测试文件全部归属。`,
  );
  return 0;
}

function runSuite(suiteId) {
  const suite = loadManifest().suites.find((candidate) => candidate.id === suiteId);
  if (suite === undefined) {
    console.error(`未知集成套件：${suiteId}`);
    return 1;
  }
  mkdirSync(reportDirectory, { recursive: true });
  const reportFile = join(reportDirectory, `${suite.id}.json`);
  const vitest = join(repositoryRoot, "node_modules", "vitest", "vitest.mjs");
  const started = Date.now();
  const child = spawnSync(process.execPath, [vitest, ...vitestArguments(suite, reportFile)], {
    cwd: repositoryRoot,
    stdio: "inherit",
    env: process.env,
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (child.status !== 0) {
    console.error(`集成套件 ${suite.id} 执行失败（退出码 ${child.status ?? "未知"}，${seconds}s）`);
    return child.status || 1;
  }
  let report;
  try {
    report = JSON.parse(readFileSync(reportFile, "utf8"));
  } catch {
    console.error(`集成套件 ${suite.id} 没有生成可核对的 JSON 报告`);
    return 1;
  }
  const problems = evaluateSuiteReport(suite, report);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`集成套件 ${suite.id}：${problem}`);
    return 1;
  }
  console.log(`集成套件 ${suite.id} 通过（${seconds}s）`);
  return 0;
}

function main(argv) {
  const [command, argument] = argv;
  if (command === "check") return runCheck();
  if (command === "run" && argument) return runSuite(argument);
  console.error("用法：node scripts/integration-suites.mjs check | run <套件 id>");
  return 2;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
