import { DatabaseSync, constants } from "node:sqlite";
process.once("message", (message) => {
  const { path, sql } = message as { path: string; sql: string };
  const db = new DatabaseSync(path, { allowExtension: false });
  try {
    db.enableDefensive(true);
    db.setAuthorizer((code, arg1) => {
      if (code === constants.SQLITE_ATTACH || code === constants.SQLITE_DETACH)
        return constants.SQLITE_DENY;
      if (
        code === constants.SQLITE_PRAGMA &&
        ![
          "table_info",
          "table_xinfo",
          "table_list",
          "index_list",
          "index_info",
          "foreign_key_list",
          "integrity_check",
          "quick_check",
        ].includes(String(arg1).toLowerCase())
      )
        return constants.SQLITE_DENY;
      return constants.SQLITE_OK;
    });
    const statement = db.prepare(sql),
      columns = statement.columns().map((c) => c.name);
    if (columns.length) {
      const rows = [];
      let truncated = false,
        size = 0;
      for (const row of statement.iterate()) {
        size += Buffer.byteLength(JSON.stringify(row));
        if (rows.length >= 500 || size > 2 * 1024 * 1024) {
          truncated = true;
          break;
        }
        rows.push(row);
      }
      process.send!({ columns, rows, truncated });
    } else
      process.send!({
        columns: [],
        rows: [],
        changes: statement.run().changes,
      });
  } catch {
    process.send!({ error: "sqlFailed" });
  } finally {
    db.close();
    process.disconnect();
  }
});
