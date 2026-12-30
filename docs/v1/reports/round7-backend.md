# Round 7: backend report

Author: backend developer. Branch `v1-app`. Commit `c43f794`, plus this report. Nothing in `app/` was touched.

Input: `docs/qa/design-r2.md`. The design evaluator restarted `ekara serve --port 8780` a few seconds after stopping it, and the server bound port 47449 without saying so.

## Cause

`ekara serve` probed the port with a plain socket (no `SO_REUSEADDR`), then let uvicorn bind it again.
- After a stop, the server's last connections sit in TIME_WAIT for up to a minute. During that time the plain probe failed.
- The probe then fell back to an OS-assigned port, even though `--port` had been given.
- There was also a small race: between the probe closing and uvicorn binding, another process could take the port.

## Fix (`core/src/ekara_core/cli.py`)

- `bind_server_socket(port)` creates the listening socket itself, with `SO_REUSEADDR`, and binds it before the server starts. uvicorn is started with `Server.run(sockets=[sock])`, so the race is gone too.
- **An explicit `--port`** is used or refused, never replaced:
  - A port in TIME_WAIT is reused at once.
  - A port with a live listener raises `PortInUse`, which ends with `ekara: error: port 8780 is in use (another ekara serve?)` and exit code 2.
- **With no `--port`** (the default is now `None`), 8765 is tried first, then any free port. The JSON line and the URL printed are the same as before.
- The README quick start now states this behaviour.

There is no RPC contract change.

## Tests (`core/tests/test_cli.py`)

| Test | Covers |
|---|---|
| `test_restart_on_the_same_port_immediately` | Leaves a port in TIME_WAIT with the server side closing first. Shows that a plain bind fails (the old bug), and that `bind_server_socket(port)` gets the same port. |
| `test_serve_restarts_on_the_same_port` (end to end) | Starts `ekara serve --port P`, keeps an HTTP keep-alive connection open, stops it with SIGTERM, and starts it again immediately. The second server reports port P. Both processes are stopped by PID. |
| `test_explicit_busy_port_is_an_error` | With a live listener on P, `ekara serve --port P` exits with 2 and prints "port P is in use (another ekara serve?)". |
| `test_no_port_picks_a_free_one` | With the default port busy, another free port is chosen. With it free, the default port itself is used. |

```
$ uv run --project core pytest core/tests scripts/tests -q
263 passed in 89.98s

$ uv run --project core ruff check
All checks passed!

$ uv run --project core python scripts/check_licenses.py ; echo $?
0
```
