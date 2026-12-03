const { Client } = require('pg');

(async () => {
  const c = new Client({ host: 'localhost', port: 5432, user: 'postgres', database: 'web_jb' });
  await c.connect();

  const tables = await c.query(
    "select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by table_name"
  );
  console.log('TABLES (' + tables.rows.length + '):', tables.rows.map((r) => r.table_name).join(', '));

  const money = await c.query(
    "select table_name, column_name, data_type from information_schema.columns where table_schema='public' and data_type in ('bigint','double precision','numeric','real') order by table_name, column_name"
  );
  console.log('\nMONEY COLUMNS (must be bigint):');
  for (const r of money.rows) console.log(`  ${r.table_name}.${r.column_name} -> ${r.data_type}`);

  const fk = await c.query(
    "select tc.table_name, kcu.column_name, ccu.table_name as ref_table from information_schema.table_constraints tc join information_schema.key_column_usage kcu on tc.constraint_name=kcu.constraint_name and tc.table_schema=kcu.table_schema join information_schema.constraint_column_usage ccu on ccu.constraint_name=tc.constraint_name and ccu.table_schema=tc.table_schema where tc.constraint_schema='public' and tc.constraint_type='FOREIGN KEY' order by tc.table_name, kcu.column_name"
  );
  console.log('\nFOREIGN KEYS (' + fk.rows.length + '):');
  for (const r of fk.rows) console.log(`  ${r.table_name}.${r.column_name} -> ${r.ref_table}`);

  const uq = await c.query(
    "select i.relname as index_name, t.relname as table_name from pg_index ix join pg_class i on i.oid=ix.indexrelid join pg_class t on t.oid=ix.indrelid join pg_namespace n on n.oid=t.relnamespace where n.nspname='public' and ix.indisunique and not ix.indisprimary order by t.relname"
  );
  console.log('\nUNIQUE INDEXES (' + uq.rows.length + '):');
  for (const r of uq.rows) console.log(`  ${r.table_name}: ${r.index_name}`);

  await c.end();
})().catch((e) => console.error(e.message));
