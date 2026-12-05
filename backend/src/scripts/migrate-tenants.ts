// Ye script saare existing client databases mein schema changes / new tables automatically sync karti hai
// Command: pnpm run migrate:tenants

import { Pool } from 'pg';
import { migrateTenant } from '../database/tenant-migrations';
import * as dotenv from 'dotenv';

dotenv.config();

async function migrateAllTenants() {
  const masterPool = new Pool({
    host: process.env.MASTER_DB_HOST || 'localhost',
    port: parseInt(process.env.MASTER_DB_PORT || '5432', 10),
    database: process.env.MASTER_DB_NAME || 'crm_master',
    user: process.env.MASTER_DB_USER || 'postgres',
    password: process.env.MASTER_DB_PASSWORD || 'password',
  });

  try {
    console.log('Fetching active client databases from crm_master...');
    const res = await masterPool.query(`SELECT id, name, slug, db_name FROM companies `);
    const companies = res.rows;

    console.log(`Found ${companies.length} company databases to migrate.`);

    let failed = 0;

    for (const company of companies) {
      console.log(`Migrating database for: ${company.name} (${company.db_name})...`);
      const clientPool = new Pool({
        host: process.env.MASTER_DB_HOST || 'localhost',
        port: parseInt(process.env.MASTER_DB_PORT || '5432', 10),
        database: company.db_name,
        user: process.env.MASTER_DB_USER || 'postgres',
        password: process.env.MASTER_DB_PASSWORD || 'password',
        max: 2,
      });

      try {
        await migrateTenant(clientPool);
        console.log(` Successfully synced schema for ${company.db_name}`);
      } catch (clientErr: any) {
        failed++;
        console.error(`❌ Failed migrating ${company.db_name}:`, clientErr.message);
      } finally {
        await clientPool.end();
      }
    }

    if (failed) throw new Error(`${failed} tenant migrations failed`);
    console.log('All tenant database migrations completed successfully!');
  } catch (err: any) {
    console.error('Migration process failed:', err.message);
    process.exit(1);
  } finally {
    await masterPool.end();
  }
}

migrateAllTenants();

