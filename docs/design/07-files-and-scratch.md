# 07 · Files & scratch

Requirements: FS-01–08. Related: CC-02–05 (doc 08).

## Sources of file events

| Source | How it is captured | Attribution |
|---|---|---|
| Ekara agent `files.write` / `files.move` / `files.delete` tools | the tool implementation itself records the event | `agent:<model>`, `turn_id`, `tool_call_id` |
| Claude Code `Write`/`Edit`/`NotebookEdit` | Agent SDK tool events (doc 08) | `claude-code`, `turn_id`, `tool_call_id` |
| Claude Code `Bash`, any cell run | folder watcher, attributed by time window | the command's or the cell's `run_id` |
| ACP agents (FS-07) | `fs/write_text_file` served by Ekara where the agent uses it; otherwise watcher | agent name |
| User in the app (save, rename) | app action | `user` |

## The watcher (FS-03)

**Library.** `watchfiles` (MIT; Rust `notify` underneath: inotify, FSEvents, ReadDirectoryChangesW). It watches the project root.

**Ignored paths.**
- `.git/`, `.venv/`
- Ekara's own `.ekara/` writes, apart from `scratch/`
- anything matching `.gitignore`, unless the user turns that off

**Attribution window.**
- The runner opens a window when a cell or tool command starts and closes it at finish plus 500 ms.
- Events inside the window are credited to that run.
- When windows overlap (rare, since execution is serialized per kernel), the event is credited to both runs and flagged.
- Events outside any window are credited to `external`. That covers your editor, git and other programs.

**Event content.**
- Each event records `{file_event_id, ts, op: create|modify|move|delete, path (absolute), size, sha256 (files ≤ 50 MB), actor, run_id?, turn_id?, tool_call_id?}`.
- Text files of 1 MB or less get a unified diff against the previous content. A rolling copy of watched text files under 1 MB is kept in `.ekara/events/shadow/`, content-addressed and pruned.
- Events are appended to `.ekara/events/files.jsonl` and published as `file.changed`.

## Files panel (FS-01, FS-02)

```
Activity ▾ group by: turn | cell | folder        filter: agent · claude code · cells · external
─ turn t-01J… "train baseline" · claude-code · 4 files
   + models/baseline.pkl          12.4 MB   created   ⋯
   ~ src/train.py                 +18 −3    modified  ⋯   [diff]
   + .ekara/scratch/s1/tmp_eval.csv  2 KB   created   ⋯
─ cell c7a8b9c run 14:02 · 1 file
   + reports/fig_loss.png         88 KB     created   ⋯
```

The ⋯ menu on each file has:
- Open: in Ekara's viewer (text, image, CSV/Parquet via the grid, PDF), or in the OS default app (`tauri-plugin-opener`)
- Reveal in Finder or the file manager
- Copy absolute path
- Move or rename, with a folder picker inside the project
- Delete, which goes to trash (FS-05)
- Show diff and History, which lists every event for that path

## Write boundary (FS-04)

**Scope.** The agent's file tools resolve paths with `realpath` and accept only paths inside the project root. This also fixes the symlink issue parked in M1.

**Writes outside the project.** These raise an approval request that shows the absolute path and the reason the agent gave. The user can approve once, approve for the session, or deny.

**Temp files.** The agent is told to use `.ekara/scratch/<session_id>/`, and its kernel and tool processes get `TMPDIR`, `TEMP` and `TMP` pointing there. Code that calls `tempfile.mkdtemp()` therefore lands in scratch too.

## Trash (FS-05)

- Agent deletions and panel deletions move the file to `.ekara/trash/<file_event_id>/<original name>`, with a `meta.json` recording the original path.
- Restore puts the file back. If the path is taken, the user is asked first.
- Moving the file to the OS trash instead is a setting, implemented with `send2trash` (BSD).
- Ekara never deletes permanently. Emptying `.ekara/trash` is an explicit user action, and the size of the trash is shown.

## Scratch cleanup (FS-06)

When a session ends (kernel shutdown, app close or agent session end), the user sees a list of scratch files. Each file can be kept in scratch, moved into the project, or deleted to trash. The choice can be remembered per project as "always keep" or "always ask". Nothing is ever deleted silently.

## Extra watched folders (FS-08, v2)

`settings.toml` gets `[files] extra_watch = ["/tmp", "~/Downloads"]`. Events from these folders are shown with a "best-effort" badge, and they are only attributed when they land inside a run window.

## Open questions

- Large binary churn, such as checkpoints saved every epoch, can make the log noisy. Collapse repeated modifications of the same path within one run into a single event with a count.
- Should the file activity log be per project only, or also global? Per project for now.
