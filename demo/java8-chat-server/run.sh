#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd ../.. && pwd)"
if [[ ! -f "$root/server-dist/cli.cjs" ]]; then
  (cd "$root" && npm run build)
fi
mvn -q -f "$root/sdk/java/pom.xml" install
mvn -q package dependency:copy-dependencies -DincludeScope=runtime
exec java -cp 'target/classes:target/dependency/*' com.synax.demo.ChatServer "$root/server-dist/cli.cjs"
