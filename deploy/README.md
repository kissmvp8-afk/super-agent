# Deployment examples

Nothing in this directory is installed, enabled or started by the repository. The files
are examples to adapt by hand, after the rehearsal has passed on the server.

## athena-resource-review.service

Runs the resource review queue supervisor. `PYTHONPATH` must contain two directories of
the release: its root (for the `super_agent` package) and `runtimes/resource_review` (the
queue's own modules import each other by bare name).

## HOME for anything that calls agy

`tools/resource_weekly.py --analyze` runs the Antigravity CLI (`agy`). The CLI keeps its
login and settings under `$HOME`, so the process that runs the weekly tool needs a valid
`HOME`: the home directory **of the user it runs as**. It is not always `/root`.

- If `HOME` is missing or empty, the analysis does not run `agy`. The attempt is recorded
  as `failed` with reason `home_missing` and counts towards the candidate's attempts.
- The analysis never invents a `HOME` and never replaces one that is set.

Under systemd, say it explicitly and keep it in step with `User=`:

    [Service]
    User=athena
    Environment=HOME=/home/athena
    ExecStart=/path/to/venv/bin/python tools/resource_weekly.py --runtime /path/to/resource-catalog/state \
        --discover --analyze --agy /home/athena/.local/bin/agy --agy-timeout 300

Under cron or a shell, check it before relying on it: `env | grep '^HOME='`.

## Options of the weekly analysis

    --agy-timeout SECONDS   agy print timeout, default 300; the process gets 20 seconds more
    --max-attempts N        analysis attempts per candidate across runs, default 3

One run analyzes at most ten different candidates, each at most once. A candidate that
fails or times out is tried again on a later run until its attempts are used up; a
completed analysis is never repeated. There is no environment variable for the timeout:
the command line is the only way to change it.

## GitHub metadata

The analysis reads a repository's public record and README from `api.github.com`,
unauthenticated by default (60 requests an hour for the whole host). To raise that limit,
set `RESOURCE_GITHUB_TOKEN` in the environment of the weekly process. It is sent only to
`api.github.com`, is never written to a log, the database or the model input, and is
removed from the environment handed to `agy`. A token with no private repository access
is enough, and is the right choice.
