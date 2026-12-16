// Provision only the worker schema in a fresh, isolated app test database.
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { openWorkerDatabase } from "../../src/server/modules/workers/db";

const { db, close } = openWorkerDatabase(process.env);
try {
  await migrate(db, {
    migrationsFolder: "src/server/modules/workers/migrations",
    migrationsSchema: "worker_fixture_history",
  });
} finally {
  await close();
}
