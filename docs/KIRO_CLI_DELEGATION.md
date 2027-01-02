# Kiro CLI delegation

Use this guide when a parent coding agent wants Kiro to do a focused, independent task and return its result.

## Local setup

- Kiro CLI is installed at `~/.local/bin/kiro-cli` (verified version: `3.14.0`). The install left shell startup files unchanged, so use the full path or add `~/.local/bin` to `PATH` yourself.
- The CLI has a saved AWS IAM Identity Center login. Check it without printing account details with `~/.local/bin/kiro-cli whoami >/dev/null 2>&1`.
- Check model IDs for the active account with `~/.local/bin/kiro-cli chat --list-models --format json`. Model names can differ between Kiro surfaces and accounts.
- The global CLI default is `claude-sonnet-5.5` (`chat.defaultModel`). Both an explicit Sonnet 5.5 run and a run using the saved default succeeded.

## Copy this instruction to a parent agent

```text
You may use the local Kiro CLI as a delegated specialist for focused, independent work.

1. Use `$HOME/.local/bin/kiro-cli`. Confirm it exists and check authentication without printing `whoami` output, since it can include account details. If the CLI is not authenticated, stop and ask the user to finish Kiro sign-in. Never ask for or print a password, access token, API key, or one-time code.
2. Query `kiro-cli chat --list-models --format json` and choose an exact model ID returned by that command. Use Sonnet 5.5 when available; the currently verified ID is `claude-sonnet-5.5`.
3. Give Kiro a self-contained task with the relevant constraints and acceptance criteria. Ask it to report its conclusion, evidence, uncertainties, and any files it changed. Kiro has a separate conversation context, so do not rely on it seeing this conversation.
4. For read-only work, run the CLI from the repository root with a narrow tool allowlist. Example:

   ```sh
   KIRO="$HOME/.local/bin/kiro-cli"
   MODEL_ID="claude-sonnet-5.5" # Replace with an ID returned by --list-models.
   TASK_PROMPT='Review the specified files for the requested issue. Do not modify files. Return findings with file and line references, or say no findings.'

   "$KIRO" chat --v3 --no-interactive \
     --model "$MODEL_ID" \
     --trust-tools=read_file,grep_search \
     --output-format stream-json \
     "$TASK_PROMPT"
   ```

5. Read the final `runFinished.data.finalText` event from the JSON Lines output and check the process exit code and `status`. Do not treat partial stream events as the final answer. Do not dump the full event stream into the user-facing response.
6. Treat Kiro's output as a second opinion. Verify claims and inspect the relevant files yourself before reporting them.

Keep delegated tasks read-only by default. For a task that needs edits, use an isolated worktree and explicitly authorize only the required file and shell tools. Do not use `--trust-all-tools` for unattended work. Check `git status` and the diff before bringing any changes back.

Follow this repository's `AGENTS.md`. For any user-facing SimPlate changes, read `docs/UI_AND_COPY_RULES.md`, and complete and record its required rendered review. Do not ask Kiro to commit, push, deploy, or contact anyone unless the user explicitly requested that action.
```

## Useful references

- [Kiro CLI headless mode](https://kiro.dev/docs/cli/headless/)
- [Kiro CLI custom agents](https://kiro.dev/docs/custom-agents/)
- [Kiro subagents](https://kiro.dev/docs/custom-agents/subagents/)
- [Kiro authentication](https://kiro.dev/docs/getting-started/authentication/)
