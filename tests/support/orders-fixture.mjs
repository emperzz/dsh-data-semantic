import { join } from 'node:path';
import { realpathSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { KnowledgeStore, SQLiteSources } from 'dsh-semantic-core';
import { seedDocument } from './seed-document.mjs';

export function ordersFixture(home) {
  const root = join(home, 'catalog');
  const path = join(realpathSync.native(home), 'sales.sqlite');
  const database = new DatabaseSync(path);
  try {
    database.exec(`
      CREATE TABLE orders(order_id TEXT, line_no INTEGER, status TEXT, note TEXT,
        PRIMARY KEY(order_id, line_no));
      INSERT INTO orders VALUES ('0012',1,'paid',NULL),('0012',2,'paid','gift'),('12',1,'unpaid',NULL);
      CREATE TABLE shipments(shipment_id TEXT PRIMARY KEY, order_id TEXT, status TEXT);
      INSERT INTO shipments VALUES ('S1','0012','in_transit'),('S2','0012','delivered');
    `);
  } finally { database.close(); }
  const sources = new SQLiteSources(join(home, 'semantic-sqlite-source.json'));
  sources.configure({ kind: 'file', path });
  const store = new KnowledgeStore(root);
  const payment = '01K00000000000000000000001';
  const order = '01K00000000000000000000002';
  seedDocument(root, 'field', { schema_version: '4.1', id: payment, name: 'payment_status', description: '订单支付状态',
    semantic_type: 'enum', enum_values: [{ value: 'paid' }, { value: 'unpaid' }] });
  seedDocument(root, 'field', { schema_version: '4.1', id: order, name: 'order_id', description: '销售订单编号，保留前导零',
    semantic_type: 'identifier' });
  const asset = { schema_version: '4.1', database: 'sales', kind: 'table', source_system: 'sqlite',
    columns: [{ name: 'order_id', data_type: 'TEXT', field_id: order }, { name: 'status', data_type: 'TEXT', field_id: payment }] };
  seedDocument(root, 'asset', { ...asset, id: 'sales.orders', table_name: 'orders' });
  const wrongBinding = { ...asset, id: 'sales.shipments', table_name: 'shipments' };
  return { root, path, sources, store, payment, order, wrongBinding };
}
