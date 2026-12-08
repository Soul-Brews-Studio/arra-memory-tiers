# memory-tiers: the arra memory store and its consolidation review (server side). `just` lists the recipes.
# The database, the tenant and the key check are arra's (ctx.host); the tests use temp databases only. ARRA_CORE_DIR: an arra checkout for the loader tests (MT_RECORD=1 re-records tests/golden from core's own routes).
plugins := env_var_or_default("ARRA_PLUGINS", env_var("HOME") + "/.arra/plugins")

default:
    @just --list

# parse every server file, and check plugin.json and the migration journal are JSON
check:
    bun build --no-bundle index.ts mt-*.ts --outdir /tmp/arra-memory-tiers-check >/dev/null
    bun -e 'for (const f of ["plugin.json", "migrations/meta/_journal.json"]) JSON.parse(require("fs").readFileSync(f, "utf8")); console.log("ok: server files parse, plugin.json and the journal are JSON")'

# unit tests, the migration, parity with core's recorded answers, and (when an arra checkout is found) the loader, guard and confidence tests
test:
    bun test --isolate tests/

# copy this checkout into arra's plugin folder (a no-op when it already is that folder)
install:
    #!/usr/bin/env bash
    set -euo pipefail
    dest="{{plugins}}/memory-tiers"
    if [ "$(cd "$dest" 2>/dev/null && pwd -P)" = "$(pwd -P)" ]; then echo "already installed here: $dest"; exit 0; fi
    mkdir -p "$dest"
    rsync -a --exclude .git --exclude node_modules --exclude tests --exclude page --exclude build.ts --exclude package.json --exclude bun.lock --exclude tsconfig.json ./ "$dest/"
    echo "installed: $dest (arra picks it up without a restart)"

# bump the CalVer version (yy.m.d-alpha.HMM) in plugin.json and package.json; `just calver --check` only prints
calver *ARGS:
    bun scripts/calver.ts {{ARGS}}
