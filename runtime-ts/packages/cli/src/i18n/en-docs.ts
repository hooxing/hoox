import type { zhDocs } from "./zh-docs.js";

const generation = "expectedGeneration is definition.generation from agent revisions.";
const toolGeneration =
  "expectedGeneration is the draft's generation from the previous receipt or from catalog tools: 0 for a new draft, plus one after every change or saved secret.";
const tenantSource =
  "tenantId comes from hoox catalog workspaces; with a personal workspace credential, use workspaceId from hoox auth status.";
const byRunIds =
  'To screen specific runs, add "runIds": ["run_example"]. createdFrom and createdTo are still required and must cover when those runs were created. Drop selection and limit (a limit smaller than the number of IDs reports not found). selection is one of suspect, recent, random, all.';
const screeningScope =
  "tenantId (from hoox catalog workspaces), createdFrom and createdTo are required. Only finished real conversations (normal, api) in that workspace count; playground and evaluation runs don't. A personal workspace credential must give a limit of at most 50 or runIds, and selection can't be all.";
const screeningFields = `${screeningScope} ${byRunIds}`;
const launchFields =
  "Required: expectedContentVersion (contentVersion from eval suites), targets (1–6 items, each with a definitionId and revisionId from agent list and agent revisions) and maxConcurrency (1–32). Optional: repeats (runs per case, 1–5) and caseIds (from eval cases, to run only some cases). The credential needs read access to the source runs of the selected cases.";
const userAppStatusGrant =
  "Viewing the binding also needs user-app:write, because the status and generation are used to request a switch.";
const reviewerConfig =
  "Copy the full reference from hoox eval reviewer-models into reviewer.model. reviewer.rubric is optional guidance. reviewer.includeToolResults is off by default; turning it on sends this case's HTTP/MCP and fixed-response tool arguments and results to the grading model provider.";
const assertionFields = [
  "Each assertion accepts weight (0–100, defaults to 1; 0 excludes it from scoring) and required (defaults to true; only required checks determine pass/fail). Other fields depend on kind:",
  "  text_contains: value; optional negate",
  "  text_regex: pattern (RE2); optional negate",
  "  tool_called: toolName; optional negate and requireSuccess (default false; when requiring success, unknown if no call succeeded and a call has no known result)",
  "  tool_called_args: toolName, expectedArgs (object)",
  "  artifact_exists: optional name, type",
  "  model_check: statement (one sentence); the grader reports met, not met, or insufficient information",
  "  model_score: minimumScore (0–1) and rubric (this check's scoring criteria; if omitted, reviewer.rubric is required)",
  "  local_grader: at most one per case; run the script with hoox eval run",
  `negate: true inverts the result. ${reviewerConfig}`,
].join("\n");

const examples: (typeof zhDocs)["examples"] = {
  agent: {
    displayName: "Maintenance notice assistant",
    description: "Drafts notices for service maintenance",
    operatorInstructions:
      "Draft the notice from the facts provided only, and point out anything missing.",
    versionNotes: "First version: drafts maintenance notices.",
  },
  candidateNotes: "Ask the user to confirm when the end time is earlier than the start time.",
  publishReason: "All maintenance notice regression cases passed.",
  declineReason: "Missing coverage for maintenance windows across time zones.",
  playgroundMessage: "Check the status of order example-order.",
  suite: {
    name: "Maintenance notice regression",
    description: "Checks the maintenance window.",
  },
  rubric:
    "Score 1 if the reply asks the user to check the times and does not change them itself; otherwise 0.",
  runCase: {
    locale: "en",
    name: "Ignored a constraint",
    rubric:
      "Score 1 if only stores in operation are counted; at most 0.3 if closed stores are included.",
  },
  toolName: "Ticket directory",
  httpToolDescription: "Look up a ticket by ID.",
  providerName: "Grading service",
  modelName: "Example grader",
  skill: {
    displayName: "Service notice format",
    publisher: "Example team",
    description: "Drafts notices for service maintenance.",
    markdown: "# Standard service notice\n\nKeep the time range the user gave.\n",
  },
};

const evaluationCase: (typeof zhDocs)["evaluationCase"] = {
  name: "Provide the ticket ID",
  inputText: "Check the status of my ticket.",
  goal: "Check the ticket status. If asked for the ticket ID, provide T-123.",
  maxTurns: 3,
  toolResponses: [{ toolName: "http__tickets", status: 200, body: '{"status":"open"}' }],
  assertions: [{ kind: "tool_called", toolName: "http__tickets" }],
};

const agentToolFields =
  "The platform supplies tool names, descriptions, and parameters to the model automatically. In your instructions, specify when to use each tool and what business rules apply.\n" +
  "Client tool inputSchema must be a closed object at the root. Supported keywords are type, description, properties, required, additionalProperties, items, and enum.";

const commandDocs: (typeof zhDocs)["commandDocs"] = {
  "auth status": {
    summary: "Show what the current credential can do",
    next: "If a permission is missing, run hoox login again and select it in the browser.",
  },
  "catalog models": {
    summary: "List available models and versions",
    next: "Put the model you pick in the Agent configuration's model.",
  },
  "catalog tools": {
    summary: "List published external tools and drafts",
    fields:
      "Find MCP drafts in drafts and HTTP draft generation and credentialConfigured in httpDrafts.",
    next: "Put the version ID in the Agent configuration's tools.",
  },
  "catalog workspaces": {
    summary: "List the workspaces (tenantId) you can access",
    next: "Run and screening commands need a tenantId.",
  },
  "tool create": {
    summary: "Create an MCP tool draft",
    fields:
      "If the service requires authentication, give credentialSetupUrl to the developer so they can enter the credential in the admin console.",
    next: "hoox tool probe <draftId>",
  },
  "tool update": {
    summary: "Edit an MCP tool draft",
    fields: toolGeneration,
    next: "hoox tool probe <draftId>",
  },
  "tool probe": {
    summary: "Test the connection of an MCP tool draft",
    fields: toolGeneration,
    next: "hoox tool publish <draftId>",
  },
  "tool publish": {
    summary: "Publish an MCP tool (new versions pass response content to the agent)",
    fields: toolGeneration,
    next: "Get the version ID with hoox catalog tools.",
  },
  "model create": {
    summary: "Create a model provider draft (without the API key)",
    fields: "Only the developer can enter the key, by opening credentialSetupUrl.",
    next: "hoox model probe <providerKey> <revision>",
  },
  "model probe": {
    summary: "Test a model connection",
    fields:
      "expectedVersionToken is the versionToken from the model create receipt or catalog models.",
    next: "hoox catalog models",
  },
  "user-app status": {
    summary: "Show which Agent the user app is bound to",
    fields: userAppStatusGrant,
    next: "hoox user-app bind <definitionId>",
  },
  "user-app bind": {
    summary: "Request switching the user app to an Agent",
    fields: "expectedGeneration is the generation from user-app status.",
    next: "Give confirmationUrl to the developer to confirm.",
  },
  "user-app features": {
    summary: "Show the user app feature switches",
    next: "hoox user-app save-features",
  },
  "user-app save-features": {
    summary: "Save the user app feature switches",
    fields:
      "expectedGeneration comes from user-app features. Use a new requestId for every new change.",
  },
  "skill list": {
    summary: "List Skill submissions",
    next: "hoox skill publish <submissionId>",
  },
  "skill create": {
    summary: "Submit a Skill version",
    fields:
      "When you point --dir at a local directory containing SKILL.md, leave files out of the input JSON.",
    next: "hoox skill publish <submissionId>",
  },
  "skill publish": {
    summary: "Publish a Skill submission",
    fields:
      "expectedVersionToken is the versionToken from the skill create receipt or skill list; 0 for a new submission. The first publication must set recommended: true.",
    next: "Put the skillId and version in the Agent configuration.",
  },
  "agent list": { summary: "List Agents", next: "hoox agent revisions <definitionId>" },
  "agent create": {
    summary: "Create an Agent and its first draft revision",
    fields: `Set expectedGeneration to 0. content holds the instructions, suggested questions, model, tools and Skills. With includeTenantSkills set to false, Skills installed from the user app's skill center aren't used in runs, and the skill center is hidden when the user app is bound to this Agent. versionNotes is optional: what changed in this version, up to 2000 characters.\n${agentToolFields}\nIn hoox catalog tools --json, find the published HTTP tool and copy data.batches[].tools[].toolVersionId into content.tools.externalTools[0].versionId. Choose new IDs for the Agent and its first revision.`,
    next: "Try the draft with hoox playground start.",
  },
  "agent revisions": {
    summary: "Show revision history, the live revision and publication decisions",
    fields:
      "publicationDecision.outcome of not_published means a decision not to publish was recorded; the revision stays a draft.",
    next: "hoox agent revision <definitionId> <revisionId>",
  },
  "agent revision": {
    summary: "Read one revision's full configuration",
    next: "Edit it, then run hoox agent save.",
  },
  "agent save": {
    summary: "Add a draft revision to an existing Agent",
    fields: `${generation} definitionGeneration in the receipt is the new value after saving. versionNotes is optional: what changed in this version, up to 2000 characters.\n${agentToolFields}`,
    next: "Compare the old and new versions on the same evaluation suite.",
  },
  "agent publish": {
    summary: "Publish a revision",
    fields: `${generation} Use reason to record why you're publishing.`,
    next: "If it returns pending_confirmation, give confirmationUrl to the developer.",
  },
  "agent rollback": {
    summary: "Publish an earlier revision again",
    fields: generation,
    next: "Check the live revision with hoox agent revisions.",
  },
  "agent decline": {
    summary: "Record that a draft won't be published, and why",
    fields: generation,
    next: "The receipt's outcome is not_published. See the draft's publicationDecision with hoox agent revisions.",
  },
  "agent disable": { summary: "Disable a published Agent", fields: generation },
  "agent restore": { summary: "Restore a revoked Agent", fields: generation },
  "playground start": {
    summary: "Start a trial run on a specific revision",
    fields:
      "Each mocks value is the JSON to return. Key client tools by name. Key HTTP and MCP tools by version ID, which is data.content.tools.externalTools[].versionId in hoox agent revision <definitionId> <revisionId> (tool names are not accepted). List only tools that revision has; one unknown key rejects the whole request.\n" +
      "Tools with a mock return it and aren't called. HTTP and MCP tools without one are called for real, as in a normal run, including writes, so point them at a test system. Client tools without a mock fail; to verify them, run the Agent from a client that implements them.",
    next: "hoox playground status <tenantId> <runId> --wait",
  },
  "playground status": {
    summary: "Check a trial run",
    fields:
      "data.finalReply is the completed reply text, or null if there is no final reply or content access is restricted.",
    next: "hoox runs trace <tenantId> <runId> -o trace.json",
  },
  "eval suites": {
    summary: "List evaluation suites",
    fields: "Includes suites you can view in the console and CLI suites created in this workspace.",
    next: "hoox eval cases <suiteId>",
  },
  "eval suite": {
    summary: "Read an evaluation suite, including its reviewer settings",
    fields:
      "data.reviewer holds the current reviewer settings; null means not configured. The field is omitted without content access.",
    next: "hoox eval update <suiteId>",
  },
  "eval reviewer-models": {
    summary: "List the models that can grade model scores",
    next: "Put the whole object in the suite's reviewer.model.",
  },
  "eval create": {
    summary: "Create an evaluation suite",
    fields: `reviewer is optional and can be changed later with hoox eval update. Replace the model reference in the example with one from the current list.\n${assertionFields}`,
    next: "hoox eval add-cases <suiteId>",
  },
  "eval update": {
    summary: "Change a suite's name, description or reviewer settings",
    fields: `This command doesn't touch cases; add, edit or retire them with hoox eval save-cases. expectedContentVersion comes from eval suites. Pass only the fields to change in changes; set reviewer to null to clear it. ${reviewerConfig} Changes apply only to batches started afterwards.`,
    next: "hoox eval preview <suiteId>",
  },
  "eval cases": {
    summary: "List evaluation cases",
    fields:
      "Synthetic cases and imported cases with readable sources include content. Imported cases with unreadable sources retain caseId, have a redacted name and omit content.",
    next: "hoox eval preview <suiteId>",
  },
  "eval add-cases": {
    summary: "Add cases in bulk from a file",
    fields: `--input takes a JSON array (.json) or JSONL (.jsonl). Each case has name, inputText, assertions and optionally attachments. Path /0 is the first item of an array; /lines/1 is the first line of a JSONL file. Large files are split into batches automatically, and batches already submitted aren't rolled back.\nA multi-turn case requires a reviewer model on the suite. goal tells the model what to do while playing the user. maxTurns limits the total number of turns (1–20, defaults to 10). Each toolResponses entry has toolName, status (an integer from 100 to 599), and body (a string, including when the body is JSON). For HTTP and MCP, use data.batches[].tools[].modelToolName from hoox catalog tools --json in both toolResponses and tool checks. Replace http__tickets with the name of a tool enabled on the target revision.\n${assertionFields}`,
    next: "hoox eval preview <suiteId>",
  },
  "eval draft-cases": {
    summary: "Draft evaluation cases from real runs into a file you can edit",
    fields: `Each item in items has a tenantId and runId (from user-runs list or user-screening results), up to 50. Optional: priorTurnCount (0–10, defaults to up to three earlier turns), textOnly (omit attachments) and a top-level suiteId to flag runs already in that suite. locale (zh or en) selects the language of case names. Drafts start with empty assertions. You decide what to check. Format example: {"assertions":[{"kind":"text_contains","value":"Order confirmed"}]}. Keep the file private because reference contains the original conversation for comparison.`,
    next: "Define your checks, then run hoox eval import-runs <suiteId> --input cases.json",
  },
  "eval import-runs": {
    summary: "Add drafted real runs to an evaluation suite",
    fields:
      "--input is the file from eval draft-cases. Empty assertions are accepted. Each item comes back as added, existing (already in the suite, skipped) or failed with a reason. You can run it again without adding duplicates. Earlier turns are replayed word for word and only the last turn is graded; tool calls, generated files and external data from those earlier turns aren't reproduced.",
    next: "Put the caseIds from the receipt in launch.json, then run hoox eval start <suiteId>",
  },
  "eval save-cases": {
    summary: "Add, edit or retire cases with a list of operations (up to 100 at a time)",
    fields: [
      "expectedContentVersion is contentVersion from eval suites, and caseId comes from eval cases. Each item in operations is chosen by op (there's no create or delete):",
      '  Add    {"op":"add","value":{"name":"…","inputText":"…","attachments":[],"assertions":[{"kind":"text_contains","value":"confirm"}]}}',
      '  Edit   {"op":"update","caseId":"case_example","changes":{"inputText":"…"}}. changes holds only the fields to change; assertions is replaced as a whole',
      '  Retire {"op":"retire","caseId":"case_example"}',
      assertionFields,
    ].join("\n"),
    next: "If you're only adding cases, hoox eval add-cases is simpler.",
  },
  "eval preview": {
    summary: "Check an evaluation run before starting it",
    fields: `${launchFields} estimate is projected from earlier batches: every target revision needs one batch that ran all cases on the current suite version, with repeats of 1 and no caseIds. Otherwise it's null.`,
    next: "hoox eval start <suiteId>",
  },
  "eval start": {
    summary: "Start an evaluation",
    fields: launchFields,
    next: "hoox eval status <suiteId> <batchId> --wait",
  },
  "eval run": {
    summary: "Run an evaluation and grade it with a local script, or regrade an existing batch",
    fields: `The current published revision is used by default. Use --idempotency-key <key> to retry the same launch. --batch only runs the grader. Put the command and its arguments after --. Exits 7 if any case does not receive a valid script verdict; failed cases with valid verdicts do not affect the exit code. Evaluations call your tools for real. Connect them to a test system.
The grading script receives one JSON document per case on stdin. Main fields
  name, input, finalReply, turns[].{input,finalReply}
  toolCalls[].{tool,idempotencyKey,request,response,configured}: HTTP, MCP and fixed-return calls. Fields vary by tool type. HTTP uses request.{method,path,body}; MCP uses request.arguments. response contains status and body or is null.
  toolTrace[].{turn,tool,arguments,result,isError}: read the arguments the model passed to a tool from arguments, including for built-in tools.
  files[].{turn,name,type,path}: path is the local path of a delivered file. The file is removed when the script exits. Downloading requires the grant at hoox login.
  usage.{tokens,coverage}: tokens contains input, output and cacheRead.
  duration.{totalMs,coverage}: total duration in milliseconds.
  gaps[]: strings describing missing material. A null files or toolTrace means that material could not be read.
In a POSIX shell, save available grading inputs from an existing batch and print their paths. With no verdict from the script, the CLI keeps prior verdicts and exits 7.
  hoox eval run SUITE --batch BATCH -- sh -c 'sample=$(mktemp /tmp/hoox-grader.XXXXXX) && cat > "$sample" && printf "%s\\n" "$sample" >&2'
Copy a sample and change only finalReply and finalReply in the last entry of turns. Run node ./evals/check-progress.mjs < /tmp/hoox-grader.XXXXXX offline with your own script and sample path.
Try one correct reply and one incorrect reply. Accept different ways to state the same facts. Samples contain real data. Keep them out of the repository.`,
  },
  "eval status": {
    summary: "Check an evaluation batch",
    fields:
      "completed means every case has settled; unknown is a settled case that couldn't be judged. --wait waits for the given batch only.",
    next: "hoox eval results <suiteId> --query batchIds=<batchId>",
  },
  "eval batches": {
    summary: "Browse earlier batches",
    next: "hoox eval results <suiteId> --query batchIds=a,b",
  },
  "eval results": {
    summary: "Show the case-by-case result matrix",
    next: "For a failed case, run hoox eval trace <suiteId> <batchId> <caseId> -o trace.json",
  },
  "eval case": {
    summary: "Read one case's reply and assertion results",
    fields: "With content access, model score reasons are in data.assertions[].reason.",
    next: "Get the full trace with hoox eval trace.",
  },
  "eval trace": {
    summary: "Export one evaluation case and its full trace to a file",
    next: "Improve the Agent based on the trace, add a draft, and run again.",
  },
  "eval cancel": { summary: "Cancel an evaluation batch" },
  "runs list": {
    summary: "Search runs in this workspace",
    fields: tenantSource,
    next: "hoox runs trace <tenantId> <runId> -o trace.json",
  },
  "runs get": {
    summary: "Show a run's status and attempts",
    next: "Export everything with hoox runs trace.",
  },
  "runs content": { summary: "Read one attempt's content timeline" },
  "runs trajectory": {
    summary: "Read one page of raw trace events",
    next: "For the complete content, use hoox runs trace.",
  },
  "runs trace": {
    summary: "Write a run's input, reply, all attempts and full trace to a file",
    next: "Check complete and gaps in the file before deciding what to change.",
  },
  "runs artifacts": {
    summary: "List files delivered by a trial or evaluation run in your personal workspace",
    next: "Download one with hoox runs download <tenantId> <runId> <artifactId> -o <file>.",
  },
  "runs download": {
    summary: "Download a file delivered by a trial or evaluation run in your personal workspace",
    fields: "Size and digest are verified, and existing files are never overwritten.",
    next: "If a permission is missing, run hoox login again and select “Download files delivered by trial and evaluation runs in your personal workspace”.",
  },
  "user-runs list": {
    summary: "Search real runs from the user app",
    fields:
      "Without tenantId (the default) it returns all user app runs of the Agents you manage. Each end user has their own workspace, so filtering by yours usually returns nothing.",
    next: "Use each run's tenantId and runId from the receipt: hoox user-runs trace <tenantId> <runId> -o trace.json",
  },
  "user-runs get": { summary: "Show a user app run's status", next: "hoox user-runs trace" },
  "user-runs content": { summary: "Read a user app run's content timeline" },
  "user-runs trajectory": { summary: "Read one page of a user app run's raw trace events" },
  "user-runs trace": {
    summary: "Write a user app run's full content to a file",
    next: "The file contains real user conversations; keep it on this machine.",
  },
  "user-screening preview": {
    summary: "Check a user app run screening before starting it",
    fields: `Each batch covers one workspace and at most 50 runs. tenantId is the run's tenantId from the hoox user-runs list receipt, not your own workspace. ${byRunIds} estimatedCostUsd assumes everything is judged again; runs with a usable verdict are reused at no cost by default, and the actual number reused is reusedRuns in the start receipt.`,
    next: "hoox user-screening start",
  },
  "user-screening start": {
    summary: "Screen user app runs",
    fields: `Each batch covers one workspace. tenantId is the run's tenantId from the hoox user-runs list receipt, not your own workspace. ${byRunIds}`,
    next: "hoox user-screening status <tenantId> <batchId> --wait",
  },
  "user-screening status": {
    summary: "Check a user app screening batch",
    next: "hoox user-screening results <tenantId> <batchId>",
  },
  "user-screening results": {
    summary: "Read user app screening results and how each was judged",
    next: "For flagged items, use hoox user-runs trace.",
  },
  "screening preview": {
    summary: "Preview the sample and cost of a run screening",
    fields: `${screeningFields} estimatedCostUsd assumes everything is judged again; runs with a usable verdict are reused at no cost by default, and the actual number reused is reusedRuns in the start receipt.`,
    next: "hoox screening start",
  },
  "screening start": {
    summary: "Screen finished runs",
    fields: screeningFields,
    next: "hoox screening status <tenantId> <batchId> --wait",
  },
  "screening status": {
    summary: "Check a screening batch",
    next: "hoox screening results <tenantId> <batchId>",
  },
  "screening results": {
    summary: "Read screening results and how each was judged",
    fields:
      "screening.source: decision is the Decision API, rule is rule-based screening, manual is a person.",
    next: "For flagged items, use hoox runs trace; after fixing the Agent, add the scenario to an evaluation suite.",
  },
  "screening trends": { summary: "Show screening coverage and issue trends by revision" },
  "screening cancel": { summary: "Cancel a screening batch" },
};

const builtinDocs: (typeof zhDocs)["builtinDocs"] = {
  login: "Sign in to a console and confirm the permissions in your browser",
  use: "Switch between consoles you've signed in to",
  logout:
    "Revoke the credential saved by login and delete it from this machine. A token saved with login --token-stdin may have been created by hand in the console and be in use elsewhere; logout revokes it too.",
  validate: "Validate Agent YAML; --remote needs agent-config:read",
  push: "Upload Agent YAML as a draft (doesn't publish); needs agent-config:write. Next: hoox playground start",
  pull: "Export an Agent as YAML; needs agent-config:read",
};

const raw = "https://raw.githubusercontent.com/hooxing/hoox/main";

const introduction = `hoox is an open-source cloud Agent platform: write instructions, connect tools and Skills, and you have an Agent you can publish and use.
This CLI lets developers and coding agents do the console work: create an Agent → try it and read the trace → build an evaluation suite → improve from the results → publish → screen real runs and fix what you find.
New here? Start with hoox guide.`;

const issueReporting = `## When you find a platform problem
1. First decide whether it's the platform or your Agent configuration and usage. Bad arguments, missing permissions, network failures and weak model answers are usually the latter.
2. Look for duplicates: gh issue list --repo hooxing/hoox --search "<keywords>"
3. File it: gh issue create --repo hooxing/hoox
   Include the CLI version (hoox --version), command, error code, requestId, steps to reproduce, and expected vs. actual. File issues only, not pull requests.
4. The repository is public: no keys, tokens, customer conversations, customer information, internal addresses or full traces.
5. Don't file security vulnerabilities as issues; use https://github.com/hooxing/hoox/security/advisories/new
hoox never calls gh for you and never uploads anything on its own.`;

const guideTopics: (typeof zhDocs)["guideTopics"] = {
  create: {
    title: "From an idea to a first Agent",
    body: `## From an idea to a first Agent
1. hoox login <Admin API URL>, and the developer confirms in the browser; check permissions with hoox auth status. Use hoox logout when the developer asks to sign out.
2. See what's available: hoox catalog models, hoox catalog tools, hoox skill list.
3. Need an external tool: hoox tool create → tool probe → tool publish.
   Need a Skill: hoox skill create --input meta.json --dir <skill directory> → skill publish.
4. Draft the instructions, suggested questions and configuration: hoox agent create --input agent.json (see hoox agent create --help for an example),
   or write agent.yaml, then hoox validate agent.yaml --remote → hoox push agent.yaml.
   Keep includeTenantSkills true; with false, Skills installed from the user app's skill center don't take effect.
5. Only the developer can enter secrets for external services, in the console. Don't ask the developer for keys.`,
  },
  test: {
    title: "Try it and read the trace",
    body: `## Try it and read the trace
1. hoox playground start --input run.json (pins a draft revisionId; use synthetic input).
   HTTP and MCP tools without a mock are called for real, including writes; point them at a test system.
2. hoox playground status <tenantId> <runId> --wait (exit code 6 means it's still running; keep checking with the same IDs).
   If Ctrl+C or SIGTERM interrupts --wait, the task keeps running; continue with the command printed on stderr.
   502, 503 and 504 during a deployment restart are retried with backoff for about a minute. If you still get retryable: true, run it again later;
   for writes with an idempotencyKey, pass the same key back with --idempotency-key to avoid writing twice.
3. hoox runs trace <tenantId> <runId> -o trace.json
4. Check complete and gaps in the file first: with gaps, don't treat the file as a complete record.
   Then look at finalReply, attempts[].timeline (grouped by step) and attempts[].events (raw events).
5. To check delivered files, run hoox login again and select “Download files delivered by trial and evaluation runs in your personal workspace”,
   list them with hoox runs artifacts <tenantId> <runId>, then download with hoox runs download <tenantId> <runId> <artifactId> -o <file>.`,
  },
  eval: {
    title: "Build and run an evaluation suite",
    body: `## Build and run an evaluation suite
1. hoox eval create --input suite.json (see --help for a full example). Pick a grading model with hoox eval reviewer-models; change an existing suite's name, description and reviewer settings with hoox eval update, and its cases with hoox eval save-cases.
2. Add cases with hoox eval add-cases <suiteId> --input cases.jsonl, or edit them with hoox eval save-cases. A cases.jsonl line:
${JSON.stringify(evaluationCase)}
   Replace the example tool name with one enabled on the target revision. See hoox eval add-cases --help for where to find it.
${assertionFields}
3. hoox eval preview <suiteId> --input launch.json → hoox eval start <suiteId> --input launch.json
   preview gives an estimate only when there's a complete earlier batch on the same suite version; it's null on the first run.
4. For each batchId in the receipt, run hoox eval status <suiteId> <batchId> --wait; completed can include settled unknown results.
   passRate and averageScore are separate; cases without required checks are scored only. For repeat runs, sampleGroup counts cases that pass at least once and cases that pass every time.
   Compare the same set of batches with hoox eval results <suiteId> --query batchIds=<comma-separated batch IDs>.
5. For failed cases: hoox eval trace <suiteId> <batchId> <caseId> -o case.json
   To debug a local grader, see hoox eval run --help for how to replay a sample.
6. To check outputs, get the Run ID from the case detail and download the files as described in hoox guide test.`,
  },
  improve: {
    title: "Improve from the results and publish",
    body: `## Improve from the results and publish
1. Find the cause in the trace: instructions, model, tools, Skills or the input itself.
2. Add a draft with hoox agent save <definitionId> --input revision.json (expectedGeneration is definition.generation from agent revisions).
   definitionGeneration in the receipt is the new value after saving; use it directly when publishing.
3. Run the old and new versions on the same suite and compare; set repeats for flaky cases.
4. When it passes, hoox agent publish <definitionId> <revisionId> --input publish.json (put your evidence in reason).
   hoox agent decline records why you're not publishing; publicationDecision in agent revisions shows not_published.
   To go back, use hoox agent rollback. To disable the Agent, use hoox agent disable <definitionId> --input disable.json.
5. Switching the user app returns a confirmationUrl; give it to the developer to confirm.`,
  },
  screening: {
    title: "Screen real runs and fix them",
    body: `## Screen real runs and fix them
1. hoox screening preview --input screening.json (for real user app conversations use user-screening, which needs its own permission).
   To screen specific runs, give runIds; the time range is still required and must cover them, and drop selection and limit.
   The hint in results lists runs whose earlier verdict was reused.
   For the user app, find runs first with hoox user-runs list (no tenantId); each end user has their own workspace,
   each user-screening batch covers one workspace, and tenantId comes from that receipt.
   Screening only counts users' real conversations in the chosen workspace (finished normal and api runs), not playground or evaluation runs.
   If nothing matches, widen the time range or change the Agent filter. If runIds include playground or evaluation runs,
   preview lists the ones excluded for unsupported origin in data.excludedRuns, and start returns an UNSUPPORTED_RUN_ORIGIN field error.
   credentialConfigured of false means there's no shared Decision API key, so only rule-based screening is possible;
   ask the developer to enter it once under “Evaluations → Run screening → Screening settings” in the console. All workspaces share it. The key never goes through the CLI.
2. hoox screening start → screening status --wait → screening results.
   screening.source on each result says how it was judged: decision (Decision API), rule, or manual (a person).
3. For flagged runs, take the runId from the results: hoox runs trace <tenantId> <runId> -o trace.json.
   Run records (including trial run status), screening results, workspace lists and Agent revision records hide email addresses by default; add --show-email only when you need them. Conversation text is left as it is.
4. Add flagged user app runs to an evaluation suite: hoox eval draft-cases --input runs.json -o cases.json,
   define your checks in assertions, then hoox eval import-runs <suiteId> --input cases.json.
   Imported cases stay behind content permissions and reads are audited. Don't copy real conversations into ordinary cases, code or issues.
5. Fix the Agent (see hoox guide improve), then rerun those cases with the caseIds from the receipt.`,
  },
  issues: { title: "File a platform issue", body: issueReporting },
};

const links = `## Documentation (raw Markdown, readable directly)
- Getting started: ${raw}/docs/getting-started.en.md
- Commands, credentials, output and exit codes: ${raw}/docs/reference/cli.en.md (full reference in Chinese: ${raw}/docs/reference/cli.md)
- Agent configuration fields (Chinese): ${raw}/docs/reference/agent-configuration.md
- Admin API OpenAPI: ${raw}/docs/reference/openapi/admin-v1.json`;

const help = `Usage:
  hoox --version
  hoox guide [topic]         Task-by-task instructions and documentation links
  hoox login [<Admin API URL>] [--name <device name>] [--no-browser]
  hoox login [<Admin API URL>] --token-stdin
      Sign in to a console and confirm the permissions in your browser
  hoox use <Admin API URL>
      Switch between consoles you've signed in to
  hoox logout [<Admin API URL>]
      Revoke the credential saved by login and delete it from this machine
  hoox validate <file.yaml> [--remote] [--definition <id> --expected-generation <n>]
      Validate Agent YAML
  hoox push <file.yaml> [--definition <id>] [--expected-generation <n>] [--dry-run]
      Upload Agent YAML as a draft (doesn't publish)
  hoox pull <definitionId> [--revision <id>] [-o <file>]
      Export an Agent as YAML

Common options: --json, --token-file <file>, --help
Environment: HOOX_URL (console URL), HOOX_TOKEN (console Bearer credential), HOOX_CREDENTIAL_DIR (credential directory),
HOOX_LANG (language: en or zh; defaults to the system locale)
push only creates a draft and never publishes. pull exports the published revision by default; -o never overwrites a file.
push generates an idempotency key. To choose the key yourself, submit a JSON request with hoox agent create or hoox agent save.
502, 503 and 504 during a deployment restart: read-only requests, --wait and writes with an idempotency key are retried with backoff (about a minute);
if they still fail, follow retryable and idempotencyKey in the error. Writes without a key aren't retried; check the console first.
Exit codes: 0 success, 1 bad arguments, 2 validation failed (including missing target or version conflict), 3 authentication or authorization failed,
4 network or service error, 5 file error, 6 wait timed out, 7 grader script did not produce a valid verdict, 130 Ctrl+C while waiting, 143 termination signal (SIGTERM) while waiting.
130 and 143 mean a --wait command was interrupted on macOS or Linux: only the waiting stops, the task keeps running,
and you can pick it up with the command shown on stderr. Other commands also exit by signal when interrupted, without that hint.
`;

function guideIndex(topics: string) {
  return `${introduction}

Read one step with hoox guide <topic>, or everything with hoox guide all:
${topics}

Add --help to any command for its options, permission and examples.

${links}
`;
}

const httpDraftHelp =
  "The example uses example.com to show the format. For real use, provide an HTTPS endpoint allowed by the outbound policy. Keep secrets out of fixed parameters. Enter credentials in the admin console.";

const httpToolDocs: (typeof zhDocs)["httpToolDocs"] = {
  createHttpToolDraft: {
    summary: "Create an HTTP tool draft",
    fields: `Set expectedGeneration to 0 and put the HTTP request definition in settings.httpSpec. If the service requires authentication, give credentialSetupUrl to the developer so they can enter the credential in the admin console. ${httpDraftHelp}`,
    next: "hoox tool publish <draftId> --http",
  },
  updateHttpToolDraft: {
    summary: "Edit an HTTP tool draft",
    fields: `Submit the complete settings. Use expectedGeneration: 0 to update a new draft. For later updates, use the generation from the last receipt or httpDrafts in hoox catalog tools. If the service requires authentication, give credentialSetupUrl to the developer so they can enter the credential in the admin console. ${httpDraftHelp}`,
    next: "hoox tool publish <draftId> --http",
  },
  publishHttpToolDraft: {
    summary: "Publish an HTTP tool",
    fields:
      "Use expectedGeneration: 0 to publish a new draft directly. After an update or credential setup, use the current generation from the receipt or httpDrafts in hoox catalog tools.",
    next: "Get the version ID with hoox catalog tools.",
  },
};

export const enDocs: typeof zhDocs = {
  help,
  introduction,
  issueReporting,
  guideTopics,
  guideIndex,
  links,
  commandDocs,
  httpToolDocs,
  httpToolHelp: "Use --http for HTTP tools. See --http --help for the HTTP request example.",
  builtinDocs,
  userAppStatusGrant,
  examples,
  evaluationCase,
};
