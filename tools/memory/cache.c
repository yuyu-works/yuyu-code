// Loaded by the disposable benchmark process only, using Node's own SQLite API.
#include <sqlite3ext.h>
SQLITE_EXTENSION_INIT1

static void cache_bytes(sqlite3_context *ctx, int argc, sqlite3_value **argv) {
  int bytes, peak;
  int rc = sqlite3_db_status(sqlite3_context_db_handle(ctx),
                            SQLITE_DBSTATUS_CACHE_USED, &bytes, &peak, 0);
  if (rc == SQLITE_OK) sqlite3_result_int(ctx, bytes);
  else sqlite3_result_error_code(ctx, rc);
}

int sqlite3_extension_init(sqlite3 *db, char **err, const sqlite3_api_routines *api) {
  SQLITE_EXTENSION_INIT2(api);
  return sqlite3_create_function(db, "cache_bytes", 0, SQLITE_UTF8 | SQLITE_DIRECTONLY,
                                 0, cache_bytes, 0, 0);
}
