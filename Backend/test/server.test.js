const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dinelink-test-'));
const dbPath = path.join(tempDir, 'dinelink.db');
process.env.DB_PATH = dbPath;
process.env.DINELINK_DISABLE_LEGACY_MIGRATION = '1';
process.env.DINELINK_ADMIN_USER = 'test-admin';
process.env.DINELINK_ADMIN_PASSWORD = 'test-password';

const { db, httpServer, wss } = require('../server');

function seedProduct(id, stock) {
  const stamp = new Date().toISOString();
  db.prepare(`
    INSERT OR REPLACE INTO products
    (id, name, description, price, image, stock, category, cooking_time, tags_json, created_at, updated_at)
    VALUES (?, ?, '', ?, 'img/standard.jpg', ?, 'Main Course', 15, '[]', ?, ?)
  `).run(id, id, 500, stock, stamp, stamp);
}

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const text = await response.text();
  let body = text ? JSON.parse(text) : null;
  return { status: response.status, body, headers: response.headers };
}

test.before(async () => {
  seedProduct('test-rice', 5);
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', resolve);
  });
});

test.after(async () => {
  await new Promise(resolve => {
    wss.close(resolve);
  });
  await new Promise(resolve => httpServer.close(resolve));
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('place order is server-priced, stock-aware, and idempotent', async () => {
  const address = httpServer.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const payload = {
    tableNumber: 7,
    sessionId: 'test-session',
    customerName: 'Test Guest',
    items: [{ id: 'test-rice', qty: 2 }]
  };

  const first = await request(baseUrl, '/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Idempotency-Key': 'test-place-order'
    },
    body: JSON.stringify(payload)
  });
  assert.equal(first.status, 201);
  assert.equal(first.body.items[0].price, 500);
  assert.equal(first.body.items[0].lineTotal, 1000);

  const retry = await request(baseUrl, '/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Idempotency-Key': 'test-place-order'
    },
    body: JSON.stringify(payload)
  });
  assert.equal(retry.status, 201);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM order_items').get().count, 1);
  assert.equal(db.prepare("SELECT stock FROM products WHERE id='test-rice'").get().stock, 3);

  const refusal = await request(baseUrl, '/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Idempotency-Key': 'test-over-stock'
    },
    body: JSON.stringify({
      ...payload,
      sessionId: 'stock-session',
      items: [{ id: 'test-rice', qty: 4 }]
    })
  });
  assert.equal(refusal.status, 409);
  assert.equal(refusal.body.code, 'INSUFFICIENT_STOCK');
});

test('cash payment rejects guests and accepts staff', async () => {
  const address = httpServer.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const login = await request(baseUrl, '/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'test-admin', password: 'test-password' })
  });
  assert.equal(login.status, 200);

  const item = db.prepare("SELECT order_id FROM order_items WHERE parent_order_id='7_test-session'").get();
  const staffHeaders = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${login.body.token}`
  };

  const cooking = await request(
    baseUrl,
    `/orders/7_test-session/item/${item.order_id}`,
    { method: 'PUT', headers: staffHeaders }
  );
  assert.equal(cooking.status, 200);
  assert.equal(cooking.body.item.status, 'cooking');

  const ready = await request(
    baseUrl,
    `/orders/7_test-session/item/${item.order_id}`,
    { method: 'PUT', headers: staffHeaders }
  );
  assert.equal(ready.status, 200);
  assert.equal(ready.body.item.status, 'ready');

  const served = await request(
    baseUrl,
    `/orders/7_test-session/item/${item.order_id}`,
    { method: 'PUT', headers: staffHeaders }
  );
  assert.equal(served.status, 200);
  assert.equal(served.body.item.status, 'served');

  await request(baseUrl, '/orders/request-bill', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tableId: '7_test-session' })
  });

  const guestPay = await request(baseUrl, '/orders/pay', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Idempotency-Key': 'guest-pay'
    },
    body: JSON.stringify({ tableId: '7_test-session', amountReceived: 1000 })
  });
  assert.equal(guestPay.status, 401);

  const staffPay = await request(baseUrl, '/orders/pay', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${login.body.token}`,
      'X-Idempotency-Key': 'staff-pay'
    },
    body: JSON.stringify({ tableId: '7_test-session', amountReceived: 1200 })
  });
  assert.equal(staffPay.status, 200);
  assert.equal(staffPay.body.amountDue, 1000);
  assert.equal(staffPay.body.changeGiven, 200);
});

test('guest service requests reach staff and can be acknowledged', async () => {
  const address = httpServer.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const login = await request(baseUrl, '/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'test-admin', password: 'test-password' })
  });
  const item = db.prepare("SELECT order_id FROM order_items WHERE parent_order_id='7_test-session'").get();

  const created = await request(baseUrl, '/orders/service-request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tableId: '7_test-session',
      orderItemId: item.order_id,
      type: 'missing'
    })
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.request.status, 'open');
  assert.equal(created.body.request.type, 'missing');

  const duplicate = await request(baseUrl, '/orders/service-request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tableId: '7_test-session',
      orderItemId: item.order_id,
      type: 'missing'
    })
  });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.duplicate, true);

  const resolved = await request(baseUrl, `/orders/service-request/${created.body.request.id}/resolve`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${login.body.token}`
    },
    body: '{}'
  });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.body.request.status, 'resolved');
});
