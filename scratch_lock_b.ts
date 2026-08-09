import { DuckDBInstance } from "duckdb";
try {
  const inst = await DuckDBInstance.create("scratch_lock.duckdb", {
    access_mode: "read_only",
  });
  const c = await inst.connect();
  const res = await c.run("SELECT count(*) AS n FROM t");
  console.log("B: READ OK", JSON.stringify(await res.getRowObjectsJS()));
} catch (e) {
  console.log("B: FAILED", String(e).slice(0, 300));
}
Deno.exit(0);