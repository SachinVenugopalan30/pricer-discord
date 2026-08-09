import { DuckDBInstance } from "duckdb";
const inst = await DuckDBInstance.create("scratch_lock.duckdb");
const c = await inst.connect();
await c.run("CREATE TABLE IF NOT EXISTS t (x INT)");
await c.run("INSERT INTO t SELECT range FROM range(100)");
console.log("A: rw open, holding 90s");
await new Promise((r) => setTimeout(r, 90_000));
console.log("A: done");
Deno.exit(0);