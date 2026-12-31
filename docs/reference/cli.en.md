# `hoox` CLI: improve your agent

English · [中文（完整参考）](cli.md)

The CLI does from the terminal what you do in the Admin Console: try an agent, read the trace, evaluate revisions and publish. Coding agents can drive it too. This page covers the main loop; the [full reference](cli.md) is in Chinese, and every command explains itself with `--help`.

## Install and sign in

Requires Node.js 20 or later.

```sh
npm install -g @hooxing/hoox-cli
hoox login http://127.0.0.1:3003   # your Admin API origin; this is the local default
hoox auth status
hoox guide
```

Your browser shows an authorization page. Check the code, and select **Manage agent versions, trial runs, evaluations, screening, and real run content in your personal workspace** to run the loop below. Remote consoles must use HTTPS. In CI, pass a token with `HOOX_URL` and `HOOX_TOKEN`.

`hoox logout [<Admin API URL>]` revokes the credential that `login` saved for that console and deletes the local copy; other consoles stay signed in. It exits `0` once the server confirms the credential is revoked or already invalid. If it can't confirm that, for example when the network is down, it still deletes the local copy, exits `4` with `REVOKE_UNCONFIRMED`, and you should revoke it on the **Admin access tokens** page. Tokens passed with `HOOX_TOKEN` or `--token-file` are never revoked. A token saved with `hoox login --token-stdin` may have been created by hand in the console and be in use elsewhere; `logout` revokes it too, so anything sharing it stops working.

Help, guides and errors follow `HOOX_LANG` (`en` or `zh`), then `LC_ALL`, `LC_MESSAGES` and `LANG`. Some messages written by the server are still in Chinese.

To let Claude Code or Codex run this loop for you, install the `hoox-admin` skill in your project:

```sh
npx skills@1.12.2 add hooxing/hoox --skill hoox-admin --agent claude-code --agent codex
```

## The loop

To change an agent you created in the console, first open it there and choose **Assign to my CLI**.

```sh
# 1. Find the agent and its live revision
hoox agent list
hoox agent revisions <definitionId>

# 2. Try a revision and read what happened
hoox playground start --input run.json
hoox playground status <tenantId> <runId> --wait
hoox runs trace <tenantId> <runId> -o trace.json

# 3. Turn what matters into test cases
hoox eval create --input suite.json
hoox eval add-cases <suiteId> --input cases.jsonl

# 4. Save an improved draft, then evaluate old and new on the same cases
hoox agent save <definitionId> --input revision.json
hoox eval start <suiteId> --input launch.json
hoox eval status <suiteId> <batchId> --wait
hoox eval results <suiteId> --query batchIds=<batchId>

# 5. Publish the revision that did better
hoox agent publish <definitionId> <revisionId> --input publish.json
```

To turn real user app conversations into cases instead, run `hoox eval draft-cases --input runs.json -o cases.json`, complete the rubrics in the file, then `hoox eval import-runs <suiteId> --input cases.json`. If a conversation was moved or branched from another one, the turns before that can't be included. This needs the permission to read real user conversations, which you grant when running `hoox login`.

Each command that takes `--input` prints an example of the file with `--help`, for instance `hoox agent save --help`. If publishing returns `pending_confirmation`, open `confirmationUrl` in the console to confirm.

Use `hoox agent disable <definitionId> --input disable.json --json` to disable a published Agent managed by your personal workspace and unbound from an enabled user app. Set `expectedGeneration` to `definition.generation` from `hoox agent revisions <definitionId>`. A successful response shows `data.status` as `disabled`. Use `hoox agent publish` to bring a disabled Agent back online.

`hoox catalog tools --json` lists published MCP and HTTP tool versions for `agent.yaml`. HTTP tools and all external tool secrets are configured, tried, and published in the Admin Console rather than with CLI tokens; responses from newly published MCP and HTTP tool versions are passed to the agent, so keep secrets out of them.

## Scripting

`--json` prints one JSON object; its fields, error codes and exit codes don't change with the language.

| Exit code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Bad command, argument or console URL |
| `2` | Validation failed, target not found or version conflict |
| `3` | Missing, invalid or insufficient credential |
| `4` | Network or server error |
| `5` | File couldn't be read or written |
| `6` | `--wait` timed out; the task is still running |
| `7` | One or more cases in `hoox eval run` did not receive a valid script verdict (failed cases with valid verdicts still exit `0`) |

`hoox validate agent.yaml` checks an [agent configuration file](agent-configuration.md) offline, without signing in.
