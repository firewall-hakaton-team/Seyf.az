#!/bin/sh
# Creates the Seyf and Keycloak roles and databases from the passwords in the
# container environment. Runs once, from docker-entrypoint-initdb.d, on an empty
# data directory; every statement is also safe to re-run by hand:
#   docker compose exec -T postgres sh /docker-entrypoint-initdb.d/01-roles.sh
#
# Roles:
#   seyf_owner  LOGIN, owns database seyf (and so its public schema); runs migrations
#   seyf_api    LOGIN, owns nothing; migrations grant it exactly what it needs
#   keycloak    LOGIN, owns database keycloak
# Passwords come from the container environment, are handed to psql as
# variables and quoted server-side with format('%L'); no SQL is string-built
# from them in the shell.
set -eu

: "${SEYF_DB_OWNER_PASSWORD:?SEYF_DB_OWNER_PASSWORD is not set}"
: "${SEYF_DB_API_PASSWORD:?SEYF_DB_API_PASSWORD is not set}"
: "${KC_DB_PASSWORD:?KC_DB_PASSWORD is not set}"

PSQL="psql -v ON_ERROR_STOP=1 --no-psqlrc --username ${POSTGRES_USER:-postgres}"

$PSQL --dbname postgres \
  -v owner_pw="$SEYF_DB_OWNER_PASSWORD" \
  -v api_pw="$SEYF_DB_API_PASSWORD" \
  -v kc_pw="$KC_DB_PASSWORD" <<'SQL'
SET password_encryption = 'scram-sha-256';

-- Roles: create when missing, then (re)set the password so a re-run follows .env
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', r)
  FROM unnest(ARRAY['seyf_owner', 'seyf_api', 'keycloak']) AS r
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
\gexec
SELECT format('ALTER ROLE seyf_owner LOGIN PASSWORD %L', :'owner_pw') \gexec
SELECT format('ALTER ROLE seyf_api   LOGIN PASSWORD %L', :'api_pw')   \gexec
SELECT format('ALTER ROLE keycloak   LOGIN PASSWORD %L', :'kc_pw')    \gexec

-- Databases
SELECT 'CREATE DATABASE seyf OWNER seyf_owner ENCODING ''UTF8'' TEMPLATE template0'
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'seyf')
\gexec
SELECT 'CREATE DATABASE keycloak OWNER keycloak ENCODING ''UTF8'' TEMPLATE template0'
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'keycloak')
\gexec
ALTER DATABASE seyf OWNER TO seyf_owner;
ALTER DATABASE keycloak OWNER TO keycloak;

-- Nobody connects to a database by default; each role gets exactly its own
REVOKE ALL ON DATABASE seyf FROM PUBLIC;
REVOKE ALL ON DATABASE keycloak FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE seyf TO seyf_owner;
GRANT CONNECT ON DATABASE seyf TO seyf_api;
GRANT ALL ON DATABASE keycloak TO keycloak;
SQL

# Inside seyf: the public schema belongs to pg_database_owner (= seyf_owner) on
# PostgreSQL 15+. Make sure nobody else can create objects in it; the runtime
# role gets USAGE only (table privileges come from the migrations).
$PSQL --dbname seyf <<'SQL'
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO seyf_api;
SQL

echo "seyf init: roles seyf_owner, seyf_api, keycloak and databases seyf, keycloak are in place"
