import { Pool } from 'pg';
import * as fs from 'fs';
import * as path from 'path';

export async function migrateTenant(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('crm_tenant_migrations'))");
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW())');
    const directory = path.join(__dirname, '..', 'sql', 'tenant');
    // Historical 003–005 were destructive screenshot seed scripts. Never run them on customer data.
    const files = fs.readdirSync(directory).filter(file => /^\d+.*\.sql$/.test(file) && !/^(003|004|005)_/.test(file)).sort();
    for (const file of files) {
      if ((await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [file])).rowCount) continue;
      if (file.startsWith('001_') && (await client.query("SELECT to_regclass('public.users') AS existing")).rows[0].existing) {
        await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [file]);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(fs.readFileSync(path.join(directory, file), 'utf8'));
        await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('crm_tenant_migrations'))").finally(() => client.release());
  }
}
