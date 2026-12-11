const WebSocket = require('ws');
const path = require('path');
const http = require('http');
const express = require('express');
const crypto = require('crypto');

const { initDatabase } = require('./db');
const { createAuthHelpers, SESSION_COOKIE_NAME } = require('./auth');

const db = initDatabase();
const app = express();
const auth = createAuthHelpers(db);

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization');
  res.header('Access-Control-Allow-Credentials', 'true');
  res.header('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.header('Vary', 'Origin');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '../Frontend')));

function nowIso() {
  return new Date().toISOString();
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function readProducts() {
  return db.prepare(`
    SELECT id, name, description, price, image, stock, category, cooking_time AS cookingTime, tags_json
    FROM products
    ORDER BY name
  `).all().map(row => ({
    id: row.id,
    name: row.name,
    description: row.description,
    price: row.price,
    image: row.image,
    stock: row.stock,
    category: row.category,
    cookingTime: row.cookingTime,
    tags: JSON.parse(row.tags_json || '[]')
  }));
}

function readTags() {
  return db.prepare(`SELECT name FROM tags ORDER BY name`).all();
}

function readOrders() {
  const orders = db.prepare(`
    SELECT id, tab_id, table_number AS tableNumber, customer_name AS customerName,
           session_id AS sessionId, created_at AS createdAt
    FROM orders
  `).all();

  return orders.map(order => ({
    ...order,
    items: db.prepare(`
      SELECT order_id AS orderId, product_id AS id, name, description, image, category,
             cooking_time AS cookingTime, unit_price AS price, qty, line_total AS lineTotal,
             status, cancel_reason AS cancelReason, order_time AS orderTime,
             status_at AS statusAt, paid_at AS paidAt
      FROM order_items
      WHERE parent_order_id = ? AND archived_at IS NULL
      ORDER BY order_time
    `).all(order.id)
  })).filter(order => order.items.length > 0);
}

function readHistory() {
  return db.prepare(`
    SELECT oi.order_id AS orderId, oi.product_id AS id, oi.name, oi.description,
           oi.image, oi.category, oi.cooking_time AS cookingTime,
           oi.unit_price AS price, oi.qty, oi.status, oi.order_time AS orderTime,
           oi.status_at AS statusAt, oi.paid_at AS paidAt, oi.archived_at AS archivedAt,
           o.table_number AS tableNumber, o.customer_name AS customerName,
           o.session_id AS sessionId
    FROM order_items oi
    JOIN orders o ON o.id = oi.parent_order_id
    WHERE oi.archived_at IS NOT NULL OR oi.status='paid'
    ORDER BY oi.archived_at DESC
  `).all();
}

function readFeedback() {
  return db.prepare(`
    SELECT id, rating, customer_name AS customerName, table_number AS tableNumber,
           session_id AS sessionId, comment, created_at AS createdAt
    FROM feedback
    ORDER BY created_at DESC
  `).all();
}

function readServiceRequests() {
  return db.prepare(`
    SELECT id, table_id AS tableId, order_item_id AS orderItemId,
           type, status, created_at AS createdAt,
           resolved_at AS resolvedAt, resolved_by AS resolvedBy
    FROM service_requests
    ORDER BY created_at DESC
  `).all();
}

app.post('/login', (req, res) => {
  const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const result = auth.authenticateCredentials(username, password);
  if (!result) return res.status(401).json({ success: false, error: 'Invalid credentials' });

  res.cookie(SESSION_COOKIE_NAME, result.token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure === true,
    maxAge: auth.SESSION_TTL_MS,
    path: '/'
  });
  return res.json({ success: true, token: result.token, user: result.user });
});

app.post('/logout', (req, res) => {
  auth.revokeRequestSession(req);
  res.clearCookie(SESSION_COOKIE_NAME, { httpOnly: true, sameSite: 'lax', path: '/' });
  res.json({ success: true });
});

app.get('/auth/me', (req, res) => {
  const staff = auth.verifyRequestSession(req);
  if (!staff) return res.status(401).json({ authenticated: false });
  return res.json({ authenticated: true, user: staff });
});

app.get('/admins', auth.requireAdmin, (req, res) => {
  const admins = db.prepare(`SELECT id, username, role FROM admins ORDER BY username`).all();
  res.json(admins);
});

app.get('/products', (req, res) => res.json(readProducts()));

app.post('/products', auth.requireAdmin, (req, res) => {
  const body = req.body || {};
  if (!body.name || body.price === undefined) {
    return res.status(400).json({ error: 'Name and price are required' });
  }
  const product = {
    id: body.id ? String(body.id) : makeId('p'),
    name: String(body.name),
    description: String(body.description || ''),
    price: Math.max(0, Math.round(Number(body.price) || 0)),
    image: String(body.image || 'img/standard.jpg'),
    stock: Math.max(0, Math.round(Number(body.stock) || 0)),
    category: String(body.category || 'Main Course'),
    cookingTime: Math.max(0, Math.round(Number(body.cookingTime) || 15)),
    tags: Array.isArray(body.tags) ? body.tags.map(String) : []
  };
  const stamp = nowIso();
  db.prepare(`
    INSERT INTO products (id, name, description, price, image, stock, category, cooking_time, tags_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(product.id, product.name, product.description, product.price, product.image, product.stock,
    product.category, product.cookingTime, JSON.stringify(product.tags), stamp, stamp);
  broadcastChange('product_update', product);
  res.status(201).json(product);
});

app.patch('/products/:id', auth.requireAdmin, (req, res) => {
  const existing = db.prepare(`SELECT * FROM products WHERE id = ?`).get(String(req.params.id));
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const body = req.body || {};
  const product = {
    id: existing.id,
    name: body.name !== undefined ? String(body.name) : existing.name,
    description: body.description !== undefined ? String(body.description) : existing.description,
    price: body.price !== undefined ? Math.max(0, Math.round(Number(body.price) || 0)) : existing.price,
    image: body.image !== undefined ? String(body.image) : existing.image,
    stock: body.stock !== undefined ? Math.max(0, Math.round(Number(body.stock) || 0)) : existing.stock,
    category: body.category !== undefined ? String(body.category) : existing.category,
    cookingTime: body.cookingTime !== undefined
      ? Math.max(0, Math.round(Number(body.cookingTime) || 15))
      : existing.cooking_time,
    tags: body.tags !== undefined
      ? (Array.isArray(body.tags) ? body.tags.map(String) : [])
      : JSON.parse(existing.tags_json || '[]')
  };
  db.prepare(`
    UPDATE products SET name=?, description=?, price=?, image=?, stock=?, category=?,
                        cooking_time=?, tags_json=?, updated_at=? WHERE id=?
  `).run(product.name, product.description, product.price, product.image, product.stock,
    product.category, product.cookingTime, JSON.stringify(product.tags), nowIso(), product.id);
  broadcastChange('product_update', product);
  res.json(product);
});

app.delete('/products/:id', auth.requireAdmin, (req, res) => {
  const result = db.prepare(`DELETE FROM products WHERE id = ?`).run(String(req.params.id));
  if (result.changes === 0) return res.status(404).json({ error: 'Not found' });
  broadcastChange('product_delete', { id: req.params.id });
  res.json({ success: true });
});

app.patch('/products/:id/recharge', auth.requireAdmin, (req, res) => {
  const amount = Math.round(Number(req.body.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Amount must be a positive number' });
  }
  const existing = db.prepare(`SELECT * FROM products WHERE id = ?`).get(String(req.params.id));
  if (!existing) return res.status(404).json({ error: 'Product not found' });

  db.transaction(() => {
    db.prepare(`UPDATE products SET stock=stock+?, updated_at=? WHERE id=?`)
      .run(amount, nowIso(), existing.id);
    db.prepare(`
      INSERT INTO stock_moves (product_id, delta, reason, ref_id, actor, created_at)
      VALUES (?, ?, 'staff_recharge', NULL, ?, ?)
    `).run(existing.id, amount, req.staff.username, nowIso());
  })();

  const updated = db.prepare(`SELECT * FROM products WHERE id = ?`).get(existing.id);
  const product = {
    id: updated.id,
    name: updated.name,
    description: updated.description,
    price: updated.price,
    image: updated.image,
    stock: updated.stock,
    category: updated.category,
    cookingTime: updated.cooking_time,
    tags: JSON.parse(updated.tags_json || '[]')
  };
  broadcastChange('product_update', product);
  res.json(product);
});

app.get('/orders', (req, res) => res.json(readOrders()));

app.get('/orders/:tableId/:sessionId', (req, res) => {
  const fullId = `${req.params.tableId}_${req.params.sessionId}`;
  const order = readOrders().find(o => String(o.id) === fullId);
  res.json(order || { items: [] });
});

app.put('/orders/:id', auth.requireAdmin, (req, res) => {
  res.status(403).json({ error: 'Replace-order mutations are not allowed' });
});

app.put('/orders/:orderId/item/:itemId', auth.requireAdmin, (req, res) => {
  const item = db.prepare(`SELECT * FROM order_items WHERE order_id=?`).get(String(req.params.itemId));
  if (!item) return res.status(404).json({ error: 'Order or Item not found' });
  const parent = db.prepare(`SELECT id FROM orders WHERE id=?`).get(String(req.params.orderId));
  if (!parent || item.parent_order_id !== parent.id) {
    return res.status(404).json({ error: 'Order or Item not found' });
  }

  const nextStatus = item.status === 'pending'
    ? 'cooking'
    : item.status === 'cooking'
      ? 'ready'
      : item.status === 'ready'
        ? 'served'
        : null;
  if (!nextStatus) return res.status(409).json({ error: `Cannot advance status from ${item.status}` });
  db.prepare(`UPDATE order_items SET status=?, status_at=? WHERE order_id=?`)
    .run(nextStatus, nowIso(), item.order_id);

  const order = readOrders().find(o => o.id === req.params.orderId);
  broadcastChange('order_update', order);
  res.json({ success: true, item: order.items.find(i => i.orderId === item.order_id) });
});

app.post('/orders', (req, res) => {
  const idempotencyKey = String(
    (req.headers['x-idempotency-key'] || req.body.idempotencyKey || '')
  ).trim();

  if (!idempotencyKey) {
    return res.status(400).json({ error: 'Idempotency key is required' });
  }

  const existingKey = db.prepare(`
    SELECT status_code, response_json
    FROM idempotency_keys
    WHERE key=? AND scope='place_order'
  `).get(idempotencyKey);

  if (existingKey) {
    return res.status(existingKey.status_code).json(JSON.parse(existingKey.response_json));
  }

  const body = req.body || {};
  const tableNumber = parseInt(body.tableNumber, 10);
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
  const customerName = typeof body.customerName === 'string'
    ? body.customerName.trim().slice(0, 100)
    : 'Guest';
  const submittedItems = Array.isArray(body.items) ? body.items : [];

  if (!Number.isInteger(tableNumber) || tableNumber <= 0 || !sessionId || submittedItems.length === 0) {
    return res.status(400).json({ error: 'Valid table, session, and at least one item are required' });
  }

  try {
    const result = db.transaction(() => {
      const grouped = new Map();
      for (const submitted of submittedItems) {
        const productId = submitted && submitted.id !== undefined ? String(submitted.id) : '';
        const qty = submitted ? parseInt(submitted.qty, 10) : 0;
        if (!productId || !Number.isInteger(qty) || qty <= 0) {
          throw Object.assign(new Error('Each item requires a product id and positive quantity'), { status: 400 });
        }
        grouped.set(productId, (grouped.get(productId) || 0) + qty);
      }

      const resolvedItems = [];
      for (const [productId, qty] of grouped.entries()) {
        const product = db.prepare(`SELECT * FROM products WHERE id=?`).get(productId);
        if (!product) {
          throw Object.assign(new Error(`Unknown product: ${productId}`), { status: 404 });
        }
        if (product.stock < qty) {
          throw Object.assign(
            new Error(`Insufficient stock for ${product.name}. Available: ${product.stock}`),
            { status: 409, code: 'INSUFFICIENT_STOCK' }
          );
        }

        const unitPrice = Math.round(Number(product.price) || 0);
        resolvedItems.push({
          product,
          qty,
          unitPrice,
          lineTotal: unitPrice * qty
        });
      }

      const stamp = nowIso();
      const orderId = `${tableNumber}_${sessionId}`;
      let order = db.prepare(`SELECT * FROM orders WHERE id=?`).get(orderId);

      if (!order) {
        const tabId = makeId('tab');
        db.prepare(`
          INSERT INTO tabs (id, table_number, session_id, customer_name, status, created_at, closed_at)
          VALUES (?, ?, ?, ?, 'open', ?, NULL)
        `).run(tabId, tableNumber, sessionId, customerName, stamp);
        db.prepare(`
          INSERT INTO orders (id, tab_id, table_number, customer_name, session_id, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(orderId, tabId, tableNumber, customerName, sessionId, stamp);
      } else {
        db.prepare(`UPDATE tabs SET customer_name=? WHERE id=?`)
          .run(customerName, order.tab_id);
      }

      for (const resolved of resolvedItems) {
        const itemId = makeId('item');
        db.prepare(`
          INSERT INTO order_items (
            order_id, parent_order_id, product_id, name, description, image, category,
            cooking_time, unit_price, qty, line_total, status, cancel_reason,
            order_time, status_at, paid_at, archived_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, NULL, NULL)
        `).run(
          itemId,
          orderId,
          resolved.product.id,
          resolved.product.name,
          resolved.product.description,
          resolved.product.image,
          resolved.product.category,
          resolved.product.cooking_time,
          resolved.unitPrice,
          resolved.qty,
          resolved.lineTotal,
          stamp,
          stamp
        );

        db.prepare(`UPDATE products SET stock=stock-?, updated_at=? WHERE id=?`)
          .run(resolved.qty, stamp, resolved.product.id);
        db.prepare(`
          INSERT INTO stock_moves (product_id, delta, reason, ref_id, actor, created_at)
          VALUES (?, ?, 'order_placed', ?, 'guest', ?)
        `).run(resolved.product.id, -resolved.qty, itemId, stamp);
      }

      const orderResult = readOrders().find(o => o.id === orderId);
      return orderResult;
    }).immediate();

    const responseBody = result;
    db.prepare(`
      INSERT INTO idempotency_keys (key, scope, status_code, response_json, created_at)
      VALUES (?, 'place_order', 201, ?, ?)
    `).run(idempotencyKey, JSON.stringify(responseBody), nowIso());

    broadcastChange('order_update', result);
    for (const item of result.items || []) {
      const product = readProducts().find(p => p.id === item.id);
      if (product) broadcastChange('product_update', product);
    }
    return res.status(201).json(result);
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code || 'ORDER_REJECTED'
      });
    }
    console.error('[POST /orders] Failed:', err);
    return res.status(500).json({ error: 'Failed to place order' });
  }
});

app.post('/orders/service-request', (req, res) => {
  const tableId = typeof req.body.tableId === 'string' ? req.body.tableId : '';
  const orderItemId = typeof req.body.orderItemId === 'string' ? req.body.orderItemId : '';
  const type = req.body.type === 'missing' ? 'missing' : 'waiter';

  if (!tableId) return res.status(400).json({ error: 'Table is required' });

  const order = db.prepare(`SELECT id FROM orders WHERE id=?`).get(tableId);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  if (orderItemId) {
    const item = db.prepare(`
      SELECT order_id, status FROM order_items
      WHERE order_id=? AND parent_order_id=? AND archived_at IS NULL
    `).get(orderItemId, tableId);
    if (!item) return res.status(404).json({ error: 'Order item not found' });
  }

  const stamp = nowIso();
  const existing = db.prepare(`
    SELECT id FROM service_requests
    WHERE table_id=? AND status='open'
      AND ((?='' AND order_item_id IS NULL) OR (?!='' AND order_item_id=?))
      AND type=?
  `).get(tableId, orderItemId, orderItemId, orderItemId, type);

  if (existing) {
    const request = db.prepare(`
      SELECT id, table_id AS tableId, order_item_id AS orderItemId,
             type, status, created_at AS createdAt,
             resolved_at AS resolvedAt, resolved_by AS resolvedBy
      FROM service_requests WHERE id=?
    `).get(existing.id);
    return res.json({ success: true, request, duplicate: true });
  }

  const id = makeId('service');
  db.prepare(`
    INSERT INTO service_requests (
      id, table_id, order_item_id, type, status, created_at, resolved_at, resolved_by
    ) VALUES (?, ?, ?, ?, 'open', ?, NULL, NULL)
  `).run(id, tableId, orderItemId || null, type, stamp);

  const request = db.prepare(`
    SELECT id, table_id AS tableId, order_item_id AS orderItemId,
           type, status, created_at AS createdAt,
           resolved_at AS resolvedAt, resolved_by AS resolvedBy
    FROM service_requests WHERE id=?
  `).get(id);

  broadcastChange('service_request_update', request);
  res.status(201).json({ success: true, request, duplicate: false });
});

app.patch('/orders/service-request/:id/resolve', auth.requireAdmin, (req, res) => {
  const request = db.prepare(`SELECT * FROM service_requests WHERE id=?`)
    .get(String(req.params.id));
  if (!request) return res.status(404).json({ error: 'Service request not found' });
  if (request.status !== 'open') return res.status(409).json({ error: 'Service request already resolved' });

  const stamp = nowIso();
  db.prepare(`
    UPDATE service_requests
    SET status='resolved', resolved_at=?, resolved_by=?
    WHERE id=? AND status='open'
  `).run(stamp, req.staff.username, request.id);

  const updated = db.prepare(`
    SELECT id, table_id AS tableId, order_item_id AS orderItemId,
           type, status, created_at AS createdAt,
           resolved_at AS resolvedAt, resolved_by AS resolvedBy
    FROM service_requests WHERE id=?
  `).get(request.id);

  broadcastChange('service_request_update', updated);
  res.json({ success: true, request: updated });
});

app.get('/service-requests', auth.requireAdmin, (req, res) => {
  res.json(readServiceRequests());
});

app.post('/orders/pay', auth.requireAdmin, (req, res) => {
  const tableId = typeof req.body.tableId === 'string' ? req.body.tableId : '';
  const amountReceived = Math.round(Number(req.body.amountReceived));
  const idempotencyKey = String(
    req.headers['x-idempotency-key'] || req.body.idempotencyKey || ''
  ).trim();

  if (!tableId) return res.status(400).json({ error: 'Table is required' });
  if (!Number.isFinite(amountReceived) || amountReceived < 0) {
    return res.status(400).json({ error: 'Valid cash amount is required' });
  }
  if (!idempotencyKey) {
    return res.status(400).json({ error: 'Idempotency key is required' });
  }

  const existingKey = db.prepare(`
    SELECT status_code, response_json
    FROM idempotency_keys
    WHERE key=? AND scope='record_cash'
  `).get(idempotencyKey);
  if (existingKey) {
    return res.status(existingKey.status_code).json(JSON.parse(existingKey.response_json));
  }

  try {
    const result = db.transaction(() => {
      const order = db.prepare(`SELECT * FROM orders WHERE id=?`).get(tableId);
      if (!order) throw Object.assign(new Error('Order not found'), { status: 404 });

      const items = db.prepare(`
        SELECT * FROM order_items
        WHERE parent_order_id=? AND status='awaiting_cash' AND archived_at IS NULL
      `).all(tableId);
      if (items.length === 0) {
        throw Object.assign(new Error('No bill is awaiting cash'), { status: 409 });
      }

      const amountDue = items.reduce((total, item) => total + item.line_total, 0);
      if (amountReceived < amountDue) {
        throw Object.assign(
          new Error(`Amount received is less than amount due: ${amountDue} CFA`),
          { status: 409, code: 'INSUFFICIENT_CASH' }
        );
      }

      const stamp = nowIso();
      const paymentId = makeId('payment');
      db.prepare(`
        INSERT INTO payments (
          id, order_id, table_number, amount_due, amount_received,
          change_given, method, recorded_by, business_day_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'cash', ?, ?, ?)
      `).run(
        paymentId,
        tableId,
        order.table_number,
        amountDue,
        amountReceived,
        amountReceived - amountDue,
        req.staff.username,
        null,
        stamp
      );

      db.prepare(`
        UPDATE order_items
        SET status='paid', status_at=?, paid_at=?
        WHERE parent_order_id=? AND status='awaiting_cash' AND archived_at IS NULL
      `).run(stamp, stamp, tableId);

      db.prepare(`UPDATE tabs SET status='closed', closed_at=? WHERE id=?`)
        .run(stamp, order.tab_id);

      return {
        success: true,
        paymentId,
        tableId,
        amountDue,
        amountReceived,
        changeGiven: amountReceived - amountDue,
        recordedAt: stamp
      };
    }).immediate();

    db.prepare(`
      INSERT INTO idempotency_keys (key, scope, status_code, response_json, created_at)
      VALUES (?, 'record_cash', 200, ?, ?)
    `).run(idempotencyKey, JSON.stringify(result), nowIso());

    const order = readOrders().find(o => o.id === tableId);
    if (order) broadcastChange('order_update', order);
    return res.json(result);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    console.error('[POST /orders/pay] Failed:', err);
    return res.status(500).json({ error: 'Failed to record cash payment' });
  }
});

app.post('/orders/request-bill', (req, res) => {
  const tableId = typeof req.body.tableId === 'string' ? req.body.tableId : '';
  if (!tableId) return res.status(400).json({ error: 'Table is required' });

  try {
    const result = db.transaction(() => {
      const order = db.prepare(`SELECT * FROM orders WHERE id=?`).get(tableId);
      if (!order) throw Object.assign(new Error('Order not found'), { status: 404 });

      const items = db.prepare(`
        SELECT * FROM order_items
        WHERE parent_order_id=? AND status='served' AND archived_at IS NULL
      `).all(tableId);
      if (items.length === 0) {
        throw Object.assign(new Error('No served items are available to pay'), { status: 409 });
      }

      const stamp = nowIso();
      db.prepare(`
        UPDATE order_items
        SET status='awaiting_cash', status_at=?
        WHERE parent_order_id=? AND status='served' AND archived_at IS NULL
      `).run(stamp, tableId);

      return {
        success: true,
        tableId,
        amountDue: items.reduce((total, item) => total + item.line_total, 0),
        status: 'awaiting_cash'
      };
    }).immediate();

    const order = readOrders().find(o => o.id === tableId);
    if (order) broadcastChange('order_update', order);
    return res.json(result);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[POST /orders/request-bill] Failed:', err);
    return res.status(500).json({ error: 'Failed to request bill' });
  }
});

app.delete('/orders/:orderId/item/:itemId', (req, res) => {
  const orderId = String(req.params.orderId);
  const itemId = String(req.params.itemId);
  const item = db.prepare(`
    SELECT * FROM order_items
    WHERE order_id=? AND parent_order_id=? AND archived_at IS NULL
  `).get(itemId, orderId);

  if (!item) return res.status(404).json({ error: 'Item not found' });
  if (item.status !== 'pending') {
    return res.status(409).json({ error: 'Cannot cancel an order that is already in progress' });
  }

  db.transaction(() => {
    const stamp = nowIso();
    db.prepare(`UPDATE order_items SET status='canceled', cancel_reason=?, status_at=? WHERE order_id=?`)
      .run('Guest cancelled', stamp, itemId);
    db.prepare(`UPDATE products SET stock=stock+?, updated_at=? WHERE id=?`)
      .run(item.qty, stamp, item.product_id);
  })();

  const order = readOrders().find(o => o.id === orderId);
  if (order) broadcastChange('order_update', order);
  const product = readProducts().find(p => p.id === item.product_id);
  if (product) broadcastChange('product_update', product);
  res.json({ success: true, message: 'Item canceled' });
});

app.patch('/orders/:orderId/item/:itemId/cancel', auth.requireAdmin, (req, res) => {
  const item = db.prepare(`SELECT * FROM order_items WHERE order_id=?`).get(String(req.params.itemId));
  if (!item) return res.status(404).json({ error: 'Order or Item not found' });
  if (item.parent_order_id !== req.params.orderId) {
    return res.status(404).json({ error: 'Order or Item not found' });
  }
  if (['ready', 'served', 'awaiting_cash', 'paid', 'canceled'].includes(item.status)) {
    return res.status(409).json({ error: 'Item cannot be canceled in its current status' });
  }
  const stamp = nowIso();
  db.transaction(() => {
    db.prepare(`UPDATE order_items SET status='canceled', cancel_reason=?, status_at=? WHERE order_id=?`)
      .run(String(req.body.reason || 'Admin cancelled'), stamp, item.order_id);
    db.prepare(`UPDATE products SET stock=stock+?, updated_at=? WHERE id=?`)
      .run(item.qty, stamp, item.product_id);
  })();
  const order = readOrders().find(o => o.id === req.params.orderId);
  broadcastChange('order_update', order);
  res.json({ success: true, message: 'Item canceled' });
});

app.delete('/orders/:id', auth.requireAdmin, (req, res) => {
  const result = db.prepare(`DELETE FROM orders WHERE id=?`).run(String(req.params.id));
  if (result.changes === 0) return res.status(404).json({ error: 'Not found' });
  broadcastChange('order_delete', { id: req.params.id });
  res.json({ success: true });
});

app.get('/history', (req, res) => res.json(readHistory()));

app.get('/tags', (req, res) => res.json(readTags()));

app.post('/tags', auth.requireAdmin, (req, res) => {
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  if (!name) return res.status(400).json({ error: 'Tag name is required' });
  db.prepare(`INSERT OR IGNORE INTO tags (name) VALUES (?)`).run(name);
  const tags = readTags();
  broadcastChange('tags_update', tags);
  res.json(tags);
});

app.delete('/tags/:name', auth.requireAdmin, (req, res) => {
  db.prepare(`DELETE FROM tags WHERE name=?`).run(String(req.params.name));
  const tags = readTags();
  broadcastChange('tags_update', tags);
  res.json(tags);
});

app.get('/feedback', (req, res) => res.json(readFeedback()));

app.post('/feedback', (req, res) => {
  const rating = parseInt(req.body.rating, 10);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ error: 'Rating must be between 1 and 5' });
  }
  const feedback = {
    id: makeId('fb'),
    rating,
    customerName: String(req.body.customerName || 'Guest').slice(0, 100),
    tableNumber: req.body.tableNumber !== undefined ? String(req.body.tableNumber).slice(0, 30) : null,
    sessionId: req.body.sessionId ? String(req.body.sessionId).slice(0, 100) : null,
    comment: String(req.body.comment || '').slice(0, 1000),
    createdAt: nowIso()
  };
  db.prepare(`
    INSERT INTO feedback (id, rating, customer_name, table_number, session_id, comment, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(feedback.id, feedback.rating, feedback.customerName, feedback.tableNumber,
    feedback.sessionId, feedback.comment, feedback.createdAt);
  broadcastChange('feedback_update', readFeedback());
  res.status(201).json({ success: true, feedback: readFeedback() });
});

const httpServer = http.createServer(app);
const wss = new WebSocket.Server({ server: httpServer });
const clients = new Set();
let liveRevision = 0;
const liveEvents = [];
const MAX_LIVE_EVENTS = 500;

function eventIsVisibleToClient(event, client) {
  if (client.scope === 'kitchen') {
    return true;
  }

  if (event.type === 'service_request_update') {
    return String(event.data && event.data.tableId || '') === String(client.tableId || '');
  }

  if (event.type === 'order_update' || event.type === 'order_delete') {
    const eventTableId = event.type === 'order_update'
      ? event.data && event.data.id
      : event.data && event.data.id;
    return String(eventTableId || '') === String(client.tableId || '');
  }

  if (['product_update', 'product_delete', 'tags_update'].includes(event.type)) {
    return true;
  }

  return false;
}

function broadcastChange(type, data) {
  liveRevision += 1;
  const event = {
    type,
    data,
    rev: liveRevision,
    timestamp: nowIso()
  };
  liveEvents.push(event);
  if (liveEvents.length > MAX_LIVE_EVENTS) {
    liveEvents.splice(0, liveEvents.length - MAX_LIVE_EVENTS);
  }

  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN && eventIsVisibleToClient(event, client)) {
      client.send(JSON.stringify(event));
    }
  }
}

app.get('/sync', (req, res) => {
  const scope = String(req.query.scope || '');
  const since = parseInt(req.query.since, 10);

  if (!['kitchen', 'table'].includes(scope)) {
    return res.status(400).json({ error: 'Valid scope is required' });
  }
  if (!Number.isInteger(since) || since < 0) {
    return res.status(400).json({ error: 'Valid since revision is required' });
  }

  if (scope === 'kitchen') {
    const staff = auth.verifyRequestSession(req);
    if (!staff) return res.status(401).json({ error: 'Authentication required' });
  } else {
    const tableId = typeof req.query.tableId === 'string' ? req.query.tableId : '';
    if (!tableId) return res.status(400).json({ error: 'Table id is required' });
  }

  if (since > 0 && liveEvents.length > 0 && since < liveEvents[0].rev - 1) {
    return res.status(409).json({ error: 'Revision gap', rev: liveRevision });
  }

  const tableId = typeof req.query.tableId === 'string' ? req.query.tableId : '';
  const events = liveEvents.filter(event => {
    if (since > 0 && event.rev <= since) return false;
    if (scope === 'kitchen') return true;
    if (event.type === 'order_update' || event.type === 'order_delete') {
      const eventTableId = event.data && event.data.id;
      return String(eventTableId || '') === tableId;
    }
    if (event.type === 'service_request_update') {
      return String(event.data && event.data.tableId || '') === tableId;
    }
    return ['product_update', 'product_delete', 'tags_update'].includes(event.type);
  });

  res.json({ rev: liveRevision, events });
});

wss.on('connection', (ws, req) => {
  clients.add(ws);
  ws.scope = 'guest';
  ws.tableId = null;
  ws.send(JSON.stringify({
    type: 'connected',
    rev: liveRevision,
    timestamp: nowIso()
  }));

  ws.on('message', raw => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (message.type !== 'subscribe') return;

    if (message.scope === 'kitchen') {
      const staff = auth.verifyRequestSession(req);
      if (!staff) {
        ws.send(JSON.stringify({
          type: 'subscribe_rejected',
          error: 'Authentication required',
          rev: liveRevision
        }));
        ws.close();
        return;
      }
      ws.scope = 'kitchen';
      ws.tableId = null;
    } else if (message.scope === 'table' && typeof message.tableId === 'string') {
      ws.scope = 'table';
      ws.tableId = message.tableId;
    } else {
      ws.scope = 'guest';
      ws.tableId = null;
    }

    ws.send(JSON.stringify({
      type: 'subscribed',
      scope: ws.scope,
      tableId: ws.tableId,
      rev: liveRevision,
      timestamp: nowIso()
    }));
  });

  ws.on('close', () => clients.delete(ws));
  ws.on('error', () => clients.delete(ws));
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[Server] DineLink listening on http://0.0.0.0:${PORT}`);
    console.log(`[Server] SQLite database: ${process.env.DB_PATH || path.join(__dirname, 'dinelink.db')}`);
  });

  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      wss.clients.forEach(ws => ws.close());
      httpServer.close(() => {
        db.close();
        process.exit(0);
      });
    });
  }
}

module.exports = { app, db, httpServer, wss };
