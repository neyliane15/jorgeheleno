#!/usr/bin/env bash
# Sobe um Postgres local temporário, aplica o stub do Supabase, aplica a
# migration DUAS vezes (idempotência), roda supabase/verify.sql e test/sql/tests.sql.
# Uso: test/sql/run.sh   (requer binários do PostgreSQL: initdb, pg_ctl, psql)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
PORT="${PGTEST_PORT:-54329}"

# Localiza os binários do servidor (Debian/Ubuntu deixam fora do PATH).
if ! command -v initdb >/dev/null 2>&1; then
  PGBIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -n1 || true)"
  [ -n "$PGBIN" ] && export PATH="$PGBIN:$PATH"
fi
command -v initdb >/dev/null || { echo "initdb não encontrado (instale postgresql)"; exit 2; }

TMP="$(mktemp -d /tmp/jh-pgtest.XXXXXX)"
chmod 755 "$TMP"

# O servidor não roda como root: usa o usuário 'postgres' quando necessário.
if [ "$(id -u)" = "0" ]; then
  id postgres >/dev/null 2>&1 || useradd -r -m postgres
  chown postgres "$TMP"
  AS=(runuser -u postgres --)
else
  AS=()
fi

cleanup() {
  "${AS[@]}" pg_ctl -D "$TMP/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT

"${AS[@]}" initdb -D "$TMP/data" -U postgres -A trust --no-sync >/dev/null
"${AS[@]}" pg_ctl -D "$TMP/data" -l "$TMP/log" -w \
  -o "-p $PORT -k $TMP -c listen_addresses=''" start >/dev/null

PSQL=(psql -X -q -v ON_ERROR_STOP=1 -h "$TMP" -p "$PORT" -U postgres -d postgres)

echo "== stub Supabase"
"${PSQL[@]}" -f "$HERE/stub_supabase.sql"
echo "== migration (1ª vez)"
"${PSQL[@]}" -f "$ROOT/supabase/migrations/0001_init.sql"
echo "== migration (2ª vez, idempotência)"
"${PSQL[@]}" -f "$ROOT/supabase/migrations/0001_init.sql"
echo "== verify.sql"
"${PSQL[@]}" -f "$ROOT/supabase/verify.sql"
echo "== testes"
"${PSQL[@]}" -f "$HERE/tests.sql"
