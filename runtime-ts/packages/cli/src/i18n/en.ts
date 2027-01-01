import { externalToolSchemaKeywords } from "@hoox/domain";
import type { FieldWording } from "@hoox/protocol";
import { enDocs } from "./en-docs.js";
import type { Messages } from "./zh.js";

const fieldWording: FieldWording = {
  invalidValue: "Invalid value",
  missing: "Required field is missing",
  allowedValues: (values) => `Invalid value; allowed: ${values.join(", ")}`,
  undeclared: (suggestion, known) =>
    suggestion === undefined
      ? `Unknown field${known.length ? `; available: ${known.join(", ")}` : ""}`
      : `Unknown field; did you mean ${suggestion}?`,
  assertionNotObject: "An assertion must be a JSON object",
  assertionKinds: (kinds) => `Available assertion kinds: ${kinds.join(", ")}`,
  minimumScore: "model_score needs a minimumScore number between 0 and 1",
  unknownOperation: (alias) =>
    `Invalid value${alias ? `; did you mean ${alias}?` : ""}; allowed: add, update, retire`,
  updateFieldsInChanges: "Unknown field; for update, put the fields to change in changes",
};

const sentence = (text: string) => (/[.?!]$/u.test(text) ? text : `${text}.`);
const staleGeneration = (serverMessage: string) => {
  // 后台消息只有中文；这里只取出其中的当前版本号。
  const current = /\d+$/u.exec(serverMessage)?.[0];
  return `expectedGeneration is out of date${current === undefined ? "" : `; the current generation is ${current}`}`;
};
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export const en: Messages = {
  docs: enDocs,
  fieldWording,
  list: (items) => items.join(", "),

  workflowHeading: "Workflow commands",
  queryUsage:
    "Pass query parameters with --query field=value. Commands that write accept --idempotency-key.",
  optionsLine: (flags) => `Options: ${flags}`,
  jsonExample: "Example JSON output",
  caseFileExample: "Example case file (JSONL, one case per line)",
  requestExample: "Example request JSON",
  queryExample: "Example query",
  queryFields: (fields) => ` [--query <field=value>]\nQuery fields: ${fields}`,
  directoryOption: " [--dir <directory>]",
  requiredPermission: (permission) =>
    `Required permission: ${permission} (see your credential with hoox auth status)`,
  fieldsNote: (text) => `Notes: ${text}`,
  nextNote: (text) => `Next: ${text}`,
  emailNote:
    "Email addresses are hidden by default, including names and workspace names that are addresses; add --show-email if you need them. Conversation text is left as it is.",

  invalidArguments: "Invalid arguments. Run hoox --help",
  invalidGuideArguments: "Invalid arguments. Run hoox guide to see the topics",
  unsupportedPushOption:
    "hoox push doesn't support this option. Run hoox push --help to see what it accepts.",
  pushIdempotencyKey: (nextOperation) =>
    `hoox push doesn't support --idempotency-key. Write the request as JSON and use ${nextOperation}.`,
  requestJsonNotYaml:
    "validate and push take Agent configuration YAML. For request JSON, use hoox agent create --input or hoox agent save --input.",
  readFailed:
    "Couldn't read the file. Check that it exists, is a regular UTF-8 file and is within the size limit",
  outputUnavailable:
    "Choose a new file name in a writable directory. Existing files are never overwritten.",
  outputWriteFailed: "Couldn't write the output file. Existing files are never overwritten",
  inputNotJsonObject: "The input must be a JSON object",
  inputHasFiles: "With --dir, leave files out of the input JSON",
  inputInvalidFields: "The input has fields that are invalid or not allowed",
  skillDirectoryUnreadable:
    "Couldn't read the Skill directory. It must be a directory of regular files, at most 256 files and 32 MiB in total",
  skillMarkdownMissing: "There's no SKILL.md at the root of the Skill directory",
  caseLineNotJson: (line) => `Line ${line} isn't valid JSON`,
  caseFileFormat: "The case file must be a JSON array or one JSON object per line",
  caseFileEmpty: "The case file is empty",
  caseNotObject: (index) => `Case ${index} must be a JSON object`,
  caseTooLarge: (index) => `Case ${index} is larger than one request allows; shorten it`,
  caseFileInvalid: "The case file has invalid fields",
  runCasesFormat: "The input must be a JSON object with a non-empty items array",
  runCasesTooMany: (limit) =>
    `At most ${limit} runs can be processed at a time; split them into several files`,
  casesPartiallyAdded: (added, contentVersion) =>
    `. ${added === 1 ? "The first case was" : `The first ${added} cases were`} added (suite version ${contentVersion}); save the cases from number ${added + 1} to a new file and retry`,

  localValid: "Local structure check passed (offline; remote references not checked)",
  remoteValid: "Remote check passed; no draft was created or published",
  remoteInvalid: "The server rejected the configuration",
  configurationInvalid: "The Agent configuration file is invalid",
  draftStatus: "Status: draft (not published)",
  noPublishedRevision: "This definition has no published revision. Choose a draft with --revision",
  yamlWritten: "YAML written to the file",
  commandFailed: "The command failed",
  plannedRuns: (total) => `Starting ${plural(total, "evaluation run")}.`,
  graderBatch: (suiteId, batchId) =>
    `Evaluation batch ${batchId}. View it in the Agent's evaluation history in the admin console or run hoox eval results ${suiteId} --query batchIds=${batchId}.`,
  graderNoRevision:
    "This Agent has no current published revision. Select a revision with --revision.",
  graderNoEvidence: (caseName) => `${caseName} · Script grading evidence unavailable`,
  graderFailed: (caseName, failure, code) =>
    `${caseName} · Unable to grade · ${
      {
        exit: `Script exited (${code ?? "unknown status"})`,
        timeout: "Script timed out",
        output_limit: "Script output exceeded the limit",
        spawn_error: `Script could not start (${code ?? "unknown status"})`,
        format: "Invalid script output",
      }[failure]
    }`,
  graderIncomplete: (ungraded, keptPrevious) =>
    keptPrevious === 0
      ? `${plural(ungraded, "case")} did not receive a valid script verdict.`
      : keptPrevious === ungraded
        ? `${plural(ungraded, "case")} did not receive a valid script verdict; previous ${ungraded === 1 ? "verdict was" : "verdicts were"} kept.`
        : `${plural(ungraded, "case")} did not receive a valid script verdict (${keptPrevious} kept ${keptPrevious === 1 ? "its" : "their"} previous verdict).`,
  materials: {
    turn: (turn, reason) => `Turn ${turn}: ${reason}`,
    detail: "Run details unavailable; files, tool calls, usage and duration are missing. ",
    tools: "Tool calls unavailable. ",
    files: "Delivered files unavailable. ",
    download: (name) => `Delivered file ${name} was not downloaded. `,
    earlierTurns: "Delivered files and tool calls for earlier turns are missing. ",
    retried: "This turn was retried; delivered files may include ones from an interrupted attempt",
    overTotal: (name) => `Delivered files exceed 128 MiB for this case; ${name} was not downloaded`,
  },
  privateOutputNotice:
    "The output may contain real end-user conversations. Content reads are audited.",
  interrupted: (resume) =>
    `Stopped waiting. The task isn't affected and keeps running. Check on it with: ${resume}`,
  platformIssueHint:
    "This may be a hoox platform problem. If it isn't your configuration or usage, see hoox guide issues to search for duplicates and file an issue.",

  invalidUrl:
    "Choose a console with hoox login <console URL> (an HTTPS origin; HTTP is fine on localhost), or set HOOX_URL",
  loginFirst: "Sign in to this console first",
  originSelected: (origin) => `Now using ${origin}`,
  loggedOut: (origin, revoked) =>
    revoked
      ? `Signed out of ${origin}: the authorization was revoked and the local credential deleted.`
      : `Signed out of ${origin}: the credential was already invalid and has been deleted locally.`,
  notLoggedIn: (origin) => `No saved credential for ${origin}; nothing to sign out of.`,
  externalTokenKept: (sources) =>
    `The token from ${sources.join(" and ")} was not saved by login, so logout did not revoke it. When you no longer need it, stop passing it and revoke it on the Admin credentials page.`,
  revokeUnconfirmed: (reason) =>
    `The local credential was deleted, but revocation could not be confirmed (${reason}); it may still be valid. Sign in to the console and revoke it on the Admin credentials page.`,
  credentialDeleteFailed: (revoked) =>
    revoked
      ? "The authorization is no longer valid, but the local credential file couldn't be deleted. Check the credential directory permissions."
      : "Revocation could not be confirmed and the local credential file couldn't be deleted. Revoke it on the Admin credentials page and check the credential directory permissions.",
  loggedIn: (origin) => `Signed in to ${origin}`,
  loggedInUntil: (origin, expiresAt, autoRenew) =>
    `Signed in to ${origin}. The credential expires at ${expiresAt}${
      autoRenew
        ? ". It renews whenever you use it; after 30 days without use, run hoox login again."
        : ". Run hoox login again after it expires."
    }`,
  credentialReadFailed: "Couldn't safely read the local credential. Sign in again",
  credentialWriteFailed:
    "Couldn't safely save the credential. Check the permissions of your credential directory",
  originReadFailed: "Couldn't safely read the saved console URL",
  originWriteFailed:
    "Couldn't save the console URL. Check the permissions of your credential directory",
  missingToken:
    "Run hoox login, or provide a valid console credential with HOOX_TOKEN or --token-file",
  enterValidToken: "Enter a valid admin credential",
  tokenRejected:
    "The admin credential is invalid, expired or revoked. Create a new one in the console and run hoox login --token-stdin again",
  authorizationLink: (url, code) =>
    `Open this link to authorize: ${url}\nCheck that the code matches: ${code}`,
  authorizationExpired: "The authorization link expired. Run hoox login again",
  loginUnreachable: "Couldn't reach the console. Check the URL and your network",
  loginVerifyUnreachable: "Couldn't verify the credential. Check the URL and your network",
  loginTokenLimit:
    "You or the platform reached the active credential limit. Revoke an unused credential in the console and run hoox login again",
  loginPendingLimit: "Too many authorization requests are pending. Run hoox login again later",
  loginFailed: "The console couldn't complete the CLI authorization",

  invalidResponse: "The server returned an invalid response",
  unauthorized: "The console credential is invalid, expired or revoked. Run hoox login again.",
  unauthorizedManualToken:
    "The console credential is invalid, expired or revoked. Run hoox login again, or provide a new token if you use one.",
  forbidden:
    "You don't have permission for this operation. Run hoox auth status to see your permissions",
  outcomeUnknown:
    "The write outcome is unknown. Check the draft in the console before pushing again",
  serviceFailed: "The server couldn't complete the request",
  serviceUnavailable: "The server is temporarily unavailable",
  requestFailed:
    "The request failed or timed out. If you don't know whether a push landed, check the draft in the console before pushing again",
  sensitiveResponse: "The response contained your credential, so it wasn't printed",
  agentNotFound:
    "Agent or revision not found. Check the IDs; objects your identity can't see are reported the same way.",
  validationFailed: "Validation failed, the target doesn't exist, or the version conflicts",
  fieldCodes: {
    INVALID: "Invalid value",
    REQUIRED: "Required field is missing",
    UNKNOWN_FIELD: "Unknown field",
    TOO_SMALL: "Value is below the allowed range",
    TOO_LARGE: "Value is above the allowed range",
    INVALID_TYPE: "Wrong type",
    INVALID_FORMAT: "Wrong format",
    CONFLICT: "Conflicts with the current state",
    UNKNOWN_SCHEMA_VERSION: "Unsupported configuration format version",
    INVALID_VALUE: "Invalid value",
    YAML_SYNTAX: "Invalid YAML syntax",
    YAML_DUPLICATE_KEY: "Duplicate key in YAML",
    YAML_ALIAS: "Invalid YAML alias",
    YAML_COMPLEXITY_LIMIT: "YAML is too deeply nested or complex",
    DOCUMENT_TOO_LARGE: "The configuration file is too large",
  },
  unsupportedSchemaKeyword: (keyword: string | undefined) =>
    `${keyword ? `${keyword} is unsupported` : "Contains an unsupported keyword"}. Supported keywords are ${externalToolSchemaKeywords.join(", ")}.`,
  fieldRejected: "The value didn't pass validation",
  otherFieldsRejected:
    "Other content didn't pass validation (check the YAML syntax and field names)",
  configurationPath: "configuration",
  staleGeneration,
  staleGenerationHint: (serverMessage) =>
    `${staleGeneration(serverMessage)}. Check definition.generation with hoox agent revisions <definitionId>.`,
  staleConflict: (serverMessage, refresh) =>
    `${staleGeneration(serverMessage)}. ${sentence(refresh)}`,
  sdkMessage: ({ code, status }) => {
    if (status === undefined && code === "NETWORK_ERROR")
      return "The Admin API request didn't complete; check whether the write happened";
    if (status === undefined && code === "INVALID_URL")
      return "The Admin API URL must use HTTPS; HTTP is fine on localhost";
    if (status === undefined && code === "INVALID_REQUEST")
      return "A required path parameter is missing";
    if (code === "INVALID_RESPONSE") return "The Admin API returned an invalid response";
    return "The Admin API couldn't complete the request";
  },

  retryNotice: (status, seconds, attempt, total) =>
    `The server is temporarily unavailable (HTTP ${status}). Retrying in ${seconds}s (${attempt}/${total}).`,
  endpointNotExposed:
    "Your credential is valid, but this deployment's entry point doesn't expose this endpoint to the CLI. Signing in again won't help; ask the operator to check the allow rules.",
  entryRejected:
    "The entry point returned 401, and it's unclear whether the credential failed or the endpoint isn't exposed. Run the command again later.",
  retryOriginal: "Run the command again later",
  outcomeUnknownWrite:
    "The write outcome is unknown. This operation has no idempotency key, so check the current state in the console before running it again",
  outcomeUnknownKeyed: (retries, key) =>
    `It still failed after ${retries} retries, so the write outcome may be unknown. Once the server is back, run the same command with --idempotency-key ${key}`,
  readFailedResume: (resume) =>
    `The read-only request still failed after retries. The outage may be ongoing; your task isn't affected. Once it recovers, keep waiting with: ${resume}`,
  readFailedRetryLater:
    "The read-only request still failed after retries. The outage may be ongoing; run the command again later",
  runCasesRetryLater:
    "It still failed after retries. Runs already in the suite are skipped, so you can run the same command again once the server is back",
  withAdvice: (message, advice) => `${sentence(message)} ${advice}`,

  next: {
    checkResult: "Check the result of the operation",
    retryWithKey: "Run the same command with the original idempotency key",
    confirmSwitch: "Confirm the user app version switch in the console",
    checkResultAndKey: "Check the result and the original idempotency key",
    reread: "Read the current object and version again",
    newAgentGeneration: "Use 0 when creating an Agent",
    userAppStatusGeneration: "Check generation with hoox user-app status",
    userAppFeaturesGeneration: "Check generation with hoox user-app features",
    draftGeneration: "Check the draft's generation with hoox catalog tools",
    definitionGeneration: (definitionId) =>
      `Check definition.generation with hoox agent revisions ${definitionId}`,
  },

  // 与后台英文授权页上的选项名称一致，测试对照后台文案。
  grants: {
    delegated: {
      "external-tools:write": "Register, probe, and publish platform MCP tools",
      "skill:publish": "Publish platform skills",
      "model-providers:write": "Draft model provider configurations and probe connections",
      "user-app:write": "Update user app settings and request entry point changes",
      "user-app-runs:read":
        "Read and screen real user conversations for managed agents, including messages and traces",
      "validation-artifacts:read":
        "Download files delivered by trial and evaluation runs in your personal workspace (excludes files from real user conversations)",
    },
    workflow:
      "Manage Agent versions (including publishing and disabling Agents), trial runs, evaluations, screening, and real run content in your personal workspace",
    write: "Write agent configuration (includes read access)",
  },
  missingGrants: (labels, note) =>
    `This login is missing the permission ${labels.map((label) => `“${label}”`).join(" and ")}. ${note ? `${note} ` : ""}Run hoox login again, select it on the authorization page, then retry.`,

  objects: {
    definitionId: "Agent",
    revisionId: "Agent revision",
    suiteId: "evaluation suite",
    caseId: "evaluation case",
    runId: "run",
    artifactId: "delivered file",
    draftId: "tool draft",
    submissionId: "Skill submission",
    providerKey: "model provider",
    revision: "model provider revision",
    evaluationBatch: "evaluation batch",
    screeningBatch: "screening batch",
    workspace: "workspace",
  },
  references: {
    agentContent: "a model, tool or Skill",
    playground: "an Agent or revision",
    caseIds: "a case (caseId)",
    suiteId: "an evaluation suite (suiteId)",
    run: "a run",
    evaluationTargets: "an Agent, revision or case (targets, caseIds)",
    runFilter: "a workspace or Agent",
    screeningScope: "a workspace or run (tenantId, runIds)",
    any: "an object",
  },
  notFound: (kinds, referenced) => {
    const target = kinds.length
      ? `the specified ${kinds.length > 1 ? `${kinds.slice(0, -1).join(", ")} or ${kinds.at(-1)}` : kinds[0]}`
      : "";
    const inBody = referenced ? `${referenced} referenced in the request` : "";
    const subject = [target, inBody].filter(Boolean).join(", or ") || "the requested object";
    return `Couldn't find ${subject}. Check the IDs; objects your identity can't see are reported the same way.`;
  },
  artifactsNotFound:
    "Delivered file not found. Make sure the run is a trial or evaluation run in your personal workspace, and check the run and file IDs on the run page in the console.",

  userSpaceHint:
    "End users' runs live in their own personal workspaces, so filtering by yours usually finds nothing. Run hoox user-runs list without tenantId, then use the tenantId and runId from the receipt.",
  declinedHint:
    "The decision not to publish was recorded. See the draft's publicationDecision with hoox agent revisions.",
  noEstimateHint:
    "estimate is null because there's no history to project from: every target revision needs one batch that ran all cases on the current suite version, with repeats of 1 and no caseIds.",
  caseContentHidden: (grant) =>
    `This page has cases from real end-user conversations, and your credential can't read their content. You need the “${grant}” permission, and the runs must belong to the user app of an Agent you manage. To read the other cases, page through one at a time with --query limit=1.`,
  draftsNeedInput:
    "Drafts listed in needsInput still have parts to fill in. Complete or delete those lines before importing.",
  priorTurnsMayBeElsewhere:
    "Drafts with prior_turns_may_be_elsewhere in limitations already reach the first turn of the conversation in this workspace. If the conversation was moved or branched from another one, the turns before that can't be included.",
  runCasesFailed:
    "Fix the failed items using their reason and errors, then run the command again with the same file; runs already added are skipped. If attachments are unavailable, add textOnly: true.",
  suiteReviewerMissing:
    "The suite has no reviewer model, so scoring assertions can't be judged. Set reviewer with hoox eval update first.",
  hintSeparator: " ",
  excludedRuns: (listed, total, userApp) => {
    const items = listed
      .map(
        (item) => `${item.runId} (${item.origin === "playground" ? "playground" : "evaluation"})`,
      )
      .join(", ");
    const suffix =
      total > listed.length ? ` and more, ${total} in total (full list in data.excludedRuns)` : "";
    const next = userApp
      ? "Find real runs you can screen with hoox user-runs list, then try again."
      : "Remove them, or find real runs you can screen with hoox runs list / hoox user-runs list, then try again.";
    return `These runs were excluded because their origin isn't supported (screening only covers finished real conversations, normal and api; playground and evaluation runs don't count): ${items}${suffix}. ${next}`;
  },
  reusedBatch: (count, finishedAt) =>
    `Reused existing results for ${plural(count, "run")} in this batch without judging again (latest verdict: ${finishedAt}; see items[].snapshot in results for each). To judge again, start a screening with runIds and "refresh": true.`,
  noMatchesUserApp:
    "Nothing matches: screening only covers users' real conversations in the chosen workspace (finished normal and api runs), not playground or evaluation runs. Take tenantId from a run in hoox user-runs list (queried without tenantId), not your own workspace; or widen the time range or change the Agent filter.",
  noMatches: (grant) =>
    `Nothing matches. Widen the time range or change the Agent filter. To screen real end-user conversations use hoox user-screening preview, which needs the separate permission “${grant}”.`,
  emptyBatchUserApp:
    "This batch matched nothing: screening only covers users' real conversations in the chosen workspace (finished normal and api runs), not playground or evaluation runs. Take tenantId from a run in hoox user-runs list (queried without tenantId), not your own workspace; or widen the time range or change the Agent filter.",
  emptyBatch: (grant) =>
    `This batch matched nothing. Widen the time range or change the Agent filter. To screen real end-user conversations use hoox user-screening start, which needs the separate permission “${grant}”.`,
  noDecisionKey:
    "There's no shared Decision API key, so this can only do rule-based screening. Ask the developer to enter it once under “Evaluations → Run screening → Screening settings” in the console; all workspaces share it.",
  noDecisionResults:
    "No Decision API verdicts on this page. If there's no shared key, ask the developer to enter it under “Evaluations → Run screening → Screening settings” in the console.",
  reusedResults: (listed, total) => {
    const items = listed.map((item) => `${item.runId} (judged ${item.finishedAt})`).join(", ");
    const more = total > listed.length ? " and more (see items[].snapshot)" : "";
    return `${plural(total, "result")} on this page reused an existing verdict: ${items}${more}. To judge again, start a screening with runIds and "refresh": true.`;
  },

  identity: {
    user: "User",
    teamSpace: "Team workspace",
    personalSpace: "Personal workspace",
    ownedSpace: (owner) => `${owner}'s personal workspace`,
    apiUser: (id) => `API user ${id}`,
    duplicate: (name, index) => `${name} (${index})`,
    hiddenHint:
      "Email addresses are hidden; add --show-email if you need them. Labels like “User N”, “Personal workspace N” and “Team workspace N” are only valid within this output.",
  },

  trace: {
    notice: "This file may contain real end-user conversations. The read was audited.",
    argumentStatus: {
      partial: "restricted fields omitted",
      limit: "over the argument capture limit",
      not_recorded: "not recorded or expired",
    },
    missingEvents: (count) =>
      `The evaluation trace is missing ${plural(count, "persisted event")}, which may affect reviewing the scoring evidence`,
    unknownTool: "unknown tool",
    toolCall: (sequence, name, reason) => `sequence ${sequence} ${name} (${reason})`,
    missingArguments: (calls, impact) =>
      `Arguments of ${plural(calls.length, "tool call")} weren't fully kept (${calls.join(", ")}). ${impact}`,
    someArgumentsMissing: (impact) =>
      `Some tool call arguments weren't fully kept (restricted fields, over the capture limit, not recorded or expired). ${impact}`,
    argumentImpact: "Missing arguments only affect reviewing tool arguments.",
    caseNeedsNoArguments: "This case's assertions don't need tool arguments.",
    caseArgumentImpact:
      "Missing arguments only affect judging and reviewing tool argument assertions; see the assertion results.",
    tooManyPages: (pages) => `The trace has more than ${pages} pages; the rest wasn't read`,
    evidenceStatus: (status) => `The server marks the trace evidence as ${status}`,
    truncatedEvents: (sequences) =>
      `${plural(sequences.length, "event")} exceeded the server's page limit, so the content was omitted (sequence: ${sequences.join(", ")})`,
    noEvents: "No trace events: they may not be recorded yet or may be past retention",
    unfinished: (status) => `The run hasn't finished (status ${status}); export again when it has`,
    attempt: (attemptId, reason) => `Attempt ${attemptId}: ${reason}`,
    noContentAccess: "This credential can't read the content",
    truncatedTimeline: (id, limit) =>
      `Timeline record ${id} keeps only the last ${limit} characters; events has the full content`,
    missingInternalEvents: (count) =>
      `The internal trace is missing ${plural(count, "event")} (gaps in sequence numbers: lost on write or expired)`,
    noAttempts: "The run has no attempts yet",
    noFinalReply: "No final reply was found",
    unfinishedReply: (stopReason) =>
      `The last reply didn't end normally (stopReason: ${stopReason})`,
    caseNoContentAccess: "This credential can't read this case's content",
    caseNoRun: "This case has no run yet",
    caseNoAttempts: "This case has no attempts yet",
    caseNoRunTrace:
      "This credential can't read this run's internal trace; the file only has the evaluation view",
  },

  artifactMetadata:
    "The server didn't return a verifiable size and digest, or the file is over 32 MiB. Check the delivered file on the run page in the console.",
  artifactInterrupted: "The download was interrupted. Check your network and download again.",
  artifactMismatch:
    "The file failed the size or digest check. Download again; if it still fails, check the delivered file on the run page in the console.",
};
