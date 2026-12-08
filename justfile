# memory-tiers: the arra memory store and its consolidation review (server side). `just` lists the recipes.
# ORACLE_DB_PATH: the database the routes read and write; default $ORACLE_DATA_DIR/oracle.db, else ~/.arra-oracle-v2/oracle.db.
plugins := env_var_or_default("ARRA_PLUGINS", env_var("HOME") + "/.arra/plugins")

default:
    @just --list

# parse every server file, and check plugin.json and the migration journal are JSON
check:
    bun build --no-bundle index.ts mt-*.ts --outdir /tmp/arra-memory-tiers-check >/dev/null
    bun -e 'for (const f of ["plugin.json", "migrations/meta/_journal.json"]) JSON.parse(require("fs").readFileSync(f, "utf8")); console.log("ok: server files parse, plugin.json and the journal are JSON")'

# unit tests, the guard, the migration, and (when an arra checkout is found) parity with core's own memory routes
test:
    bun test --isolate tests/

# copy this checkout into arra's plugin folder (a no-op when it already is that folder)
install:
    #!/usr/bin/env bash
    set -euo pipefail
    dest="{{plugins}}/memory-tiers"
    if [ "$(cd "$dest" 2>/dev/null && pwd -P)" = "$(pwd -P)" ]; then echo "already installed here: $dest"; exit 0; fi
    mkdir -p "$dest"
    rsync -a --exclude .git --exclude node_modules --exclude tests ./ "$dest/"
    echo "installed: $dest (arra picks it up without a restart)"
