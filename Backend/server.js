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
    WHERE oi.archived_at IS NOT NULL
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
      : null;
  if (!nextStatus) return res.status(409).json({ error: `Cannot advance status from ${item.status}` });
  db.prepare(`UPDATE order_items SET status=?, status_at=? WHERE order_id=?`)
    .run(nextStatus, nowIso(), item.order_id);

  const order = readOrders().find(o => o.id === req.params.orderId);
  broadcastChange('order_update', order);
  res.json({ success: true, item: order.items.find(i => i.orderId === item.order_id) });
});

app.post('/orders', (req, res) => {
  res.status(503).json({ error: 'Order placement migration is handled in the next implementation step' });
});

app.post('/orders/confirm-delivery', (req, res) => {
  res.status(503).json({ error: 'Delivery transitions are handled in the next implementation step' });
});

app.post('/orders/pay', auth.requireAdmin, (req, res) => {
  res.status(503).json({ error: 'Staff payment collection is handled in the next implementation step' });
});

app.delete('/orders/:orderId/item/:itemId', (req, res) => {
  res.status(503).json({ error: 'Cancellation migration is handled in the next implementation step' });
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

function broadcastChange(type, data) {
  const message = JSON.stringify({
    type,
    data,
    timestamp: nowIso()
  });
  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) client.send(message);
  }
}

wss.on('connection', (ws) => {
  clients.add(ws);
  ws.send(JSON.stringify({
    type: 'init',
    data: {
      products: readProducts(),
      orders: readOrders(),
      history: readHistory(),
      tags: readTags(),
      feedback: readFeedback()
    },
    timestamp: nowIso()
  }));

  ws.on('close', () => clients.delete(ws));
  ws.on('error', () => clients.delete(ws));
});

const PORT = process.env.PORT || 3000;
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
