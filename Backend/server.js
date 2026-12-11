const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');

// Create Express app
const app = express();

// CORS middleware
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Accept');
  if (req.method === 'OPTIONS') {
    res.sendStatus(200);
  } else {
    next();
  }
});

// JSON body parser
app.use(express.json());

// Serve static files from Frontend
app.use(express.static(path.join(__dirname, '../Frontend')));

// Load db.json
const dbFilePath = path.join(__dirname, 'db.json');

function loadDb() {
  try {
    const data = fs.readFileSync(dbFilePath, 'utf-8');
    return JSON.parse(data);
  } catch (err) {
    console.error('[Server] Error loading db.json:', err.message);
    return {};
  }
}

function saveDb(data) {
  try {
    fs.writeFileSync(dbFilePath, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.error('[Server] Error saving db.json:', err.message);
  }
}

// Sequential Execution Queue for Atomic DB Operations
let dbQueue = Promise.resolve();
async function executeDbAction(actionFn) {
  return new Promise((resolve, reject) => {
    dbQueue = dbQueue.then(async () => {
      try {
        const db = loadDb();
        const result = await actionFn(db);
        saveDb(db);
        resolve(result);
      } catch (err) {
        console.error('[DB Queue] Action failed:', err.message);
        reject(err);
      }
    });
  });
}

// REST API endpoints
app.get('/products', (req, res) => {
  const db = loadDb();
  res.json(db.products || []);
});

// Products CRUD
app.post('/products', async (req, res) => {
  try {
    const newProduct = await executeDbAction(db => {
      const products = db.products || [];
      const id = (Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
      const prod = { id: String(id), ...req.body };
      products.push(prod);
      db.products = products;
      return prod;
    });
    broadcastChange('product_update', newProduct);
    res.json(newProduct);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch('/products/:id', async (req, res) => {
  try {
    const updated = await executeDbAction(db => {
      const products = db.products || [];
      const idx = products.findIndex(p => String(p.id) === String(req.params.id));
      if (idx !== -1) {
        products[idx] = { ...products[idx], ...req.body };
        db.products = products;
        return products[idx];
      }
      return null;
    });
    if (updated) {
      broadcastChange('product_update', updated);
      res.json(updated);
    } else res.status(404).json({ error: 'Not found' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/products/:id', async (req, res) => {
  try {
    await executeDbAction(db => {
      const products = db.products || [];
      db.products = products.filter(p => String(p.id) !== String(req.params.id));
    });
    broadcastChange('product_delete', { id: req.params.id });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/orders', (req, res) => {
  const db = loadDb();
  res.json(db.orders || []);
});

app.get('/orders/:tableId/:sessionId', (req, res) => {
  const db = loadDb();
  const orders = db.orders || [];
  const fullId = `${req.params.tableId}_${req.params.sessionId}`;
  const order = orders.find(o => String(o.id) === fullId);
  if (order) {
    res.json(order);
  } else {
    res.json({ items: [] }); // Return empty items if no session order found
  }
});

app.put('/orders/:id', async (req, res) => {
  try {
    const updated = await executeDbAction(db => {
      const orders = db.orders || [];
      const idx = orders.findIndex(o => String(o.id) === String(req.params.id));
      if (idx !== -1) {
        orders[idx] = { ...orders[idx], ...req.body };
        db.orders = orders;
        return orders[idx];
      }
      return null;
    });
    if (updated) {
      broadcastChange('order_update', updated);
      res.json(updated);
    } else res.status(404).json({ error: 'Not found' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Atomic Item Status Update
app.put('/orders/:orderId/item/:itemId', async (req, res) => {
  try {
    const { status } = req.body;
    const result = await executeDbAction(db => {
      const orders = db.orders || [];
      const orderIdx = orders.findIndex(o => String(o.id) === String(req.params.orderId));
      if (orderIdx !== -1) {
        const itemIdx = orders[orderIdx].items.findIndex(i => String(i.orderId) === String(req.params.itemId));
        if (itemIdx !== -1) {
          orders[orderIdx].items[itemIdx].status = status;
          orders[orderIdx].items[itemIdx].statusAt = new Date().toISOString();
          db.orders = orders;
          return { success: true, order: orders[orderIdx], item: orders[orderIdx].items[itemIdx] };
        }
      }
      return null;
    });

    if (result) {
      broadcastChange('order_update', result.order);
      return res.json({ success: true, item: result.item });
    }
    res.status(404).json({ error: 'Order or Item not found' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/orders', async (req, res) => {
  try {
    const order = await executeDbAction(db => {
      const orders = db.orders || [];
      const products = db.products || [];
      const { id, tableNumber, customerName, sessionId, items } = req.body;
      let existingOrder = orders.find(o => o.id === id);

      // Reduce stock for new items
      items.forEach(item => {
        const pIdx = products.findIndex(p => String(p.id) === String(item.id));
        if (pIdx !== -1) {
          products[pIdx].stock = Math.max(0, (products[pIdx].stock || 0) - (item.qty || 1));
          broadcastChange('product_update', products[pIdx]);
        }
      });

      if (existingOrder) {
        existingOrder.items = [...existingOrder.items, ...items];
      } else {
        existingOrder = {
          id: id,
          tableNumber,
          customerName,
          sessionId,
          items: items,
          createdAt: new Date().toISOString()
        };
        orders.push(existingOrder);
      }
      db.orders = orders;
      db.products = products;
      return existingOrder;
    });
    broadcastChange('order_update', order);
    res.json(order);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Guest Delivery Confirmation
app.post('/orders/confirm-delivery', async (req, res) => {
  try {
    const { tableId, orderItemId } = req.body;
    const result = await executeDbAction(db => {
      const orders = db.orders || [];
      const oIdx = orders.findIndex(o => String(o.id) === String(tableId));
      if (oIdx !== -1) {
        const order = orders[oIdx];
        const item = order.items.find(i => String(i.orderId) === String(orderItemId));
        if (item) {
          item.status = 'delivered';
          item.statusAt = new Date().toISOString();
          return { success: true, order };
        }
      }
      return null;
    });

    if (result) {
      broadcastChange('order_update', result.order);
      return res.json({ success: true, message: 'Confirmed. Enjoy your meal!' });
    }
    res.status(404).json({ error: 'Item not found' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});


// Payment Endpoint
app.post('/orders/pay', async (req, res) => {
  try {
    const { tableId, orderItemId } = req.body;
    const result = await executeDbAction(db => {
      const orders = db.orders || [];
      const oIdx = orders.findIndex(o => o.id === tableId);
      if (oIdx !== -1) {
        const order = orders[oIdx];
        const item = order.items.find(i => i.orderId === orderItemId);
        if (item) {
          item.status = 'paid';
          item.paidAt = new Date().toISOString();
          item.statusAt = item.paidAt;
          return { success: true, order };
        }
      }
      return null;
    });

    if (result) {
      broadcastChange('order_update', result.order);
      return res.json({ success: true, message: 'Payment recorded. Archiving soon.' });
    }
    res.status(404).json({ error: 'Item not found' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Client Cancellation (Immediate Deletion)
app.delete('/orders/:orderId/item/:itemId', async (req, res) => {
  try {
    const { orderId, itemId } = req.params;
    const result = await executeDbAction(db => {
      const orders = db.orders || [];
      const products = db.products || [];
      const oIdx = orders.findIndex(o => String(o.id) === String(orderId));
      if (oIdx !== -1) {
        const order = orders[oIdx];
        const itemIdx = order.items.findIndex(i => String(i.orderId) === String(itemId));
        if (itemIdx !== -1) {
          const item = order.items[itemIdx];
          if (item.status === 'pending') {
            // Return stock on client cancellation
            const pIdx = products.findIndex(p => String(p.id) === String(item.id));
            if (pIdx !== -1) {
              products[pIdx].stock = (products[pIdx].stock || 0) + (item.qty || 1);
              broadcastChange('product_update', products[pIdx]);
            }

            order.items.splice(itemIdx, 1);
            db.products = products;
            if (order.items.length === 0) {
              orders.splice(oIdx, 1);
              return { type: 'delete', id: orderId };
            }
            return { type: 'update', order };
          }
          return { error: 'In-progress' };
        }
      }
      return null;
    });

    if (result) {
      if (result.error) return res.status(403).json({ error: 'Cannot cancel an order that is already in progress' });
      if (result.type === 'delete') broadcastChange('order_delete', { id: result.id });
      else broadcastChange('order_update', result.order);
      return res.json({ success: true, message: 'Item deleted' });
    }
    res.status(404).json({ error: 'Item not found' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Admin Cancellation (Delayed Deletion)
app.patch('/orders/:orderId/item/:itemId/cancel', async (req, res) => {
  try {
    const { orderId, itemId } = req.params;
    const { reason } = req.body;
    const result = await executeDbAction(db => {
      const orders = db.orders || [];
      const oIdx = orders.findIndex(o => String(o.id) === String(orderId));
      if (oIdx !== -1) {
        const order = orders[oIdx];
        const item = order.items.find(i => String(i.orderId) === String(itemId));
        if (item) {
          if (['ready', 'delivered', 'paid'].includes(item.status)) return { error: 'Restricted' };
          item.status = 'canceled';
          item.cancelReason = reason || 'Admin cancelled';
          item.statusAt = new Date().toISOString();
          return { success: true, order };
        }
      }
      return null;
    });

    if (result) {
      if (result.error) return res.status(403).json({ error: 'Cannot cancel ready, delivered or paid items' });
      broadcastChange('order_update', result.order);
      return res.json({ success: true, message: 'Item canceled. Deleting in 30s.' });
    }
    res.status(404).json({ error: 'Item not found' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/orders/:id', async (req, res) => {
  try {
    await executeDbAction(db => {
      const orders = db.orders || [];
      db.orders = orders.filter(o => String(o.id) !== String(req.params.id));
    });
    broadcastChange('order_delete', { id: req.params.id });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/login', (req, res) => {
  const { username, password } = req.body;
  const db = loadDb();
  const admins = db.admins || [];

  const admin = admins.find(a => a.username === username && a.password === password);

  if (admin) {
    // Generate a simple token (in a real app, use JWT)
    const token = Buffer.from(`${username}:${Date.now()}`).toString('base64');
    res.json({ success: true, token, user: { username: admin.username } });
  } else {
    res.status(401).json({ success: false, error: 'Invalid credentials' });
  }
});

app.get('/admins', (req, res) => {
  const db = loadDb();
  const admins = db.admins || [];
  res.json(admins);
});

app.get('/history', (req, res) => {
  const db = loadDb();
  res.json(db.history || []);
});

// Tags CRUD
app.get('/tags', (req, res) => {
  const db = loadDb();
  res.json(db.tags || []);
});

app.post('/tags', async (req, res) => {
  try {
    const tags = await executeDbAction(db => {
      const tags = db.tags || [];
      if (!tags.find(t => t.name === req.body.name)) {
        tags.push(req.body);
        db.tags = tags;
      }
      return tags;
    });
    broadcastChange('tags_update', tags);
    res.json(tags);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/tags/:name', async (req, res) => {
  try {
    const tags = await executeDbAction(db => {
      const tags = db.tags || [];
      db.tags = tags.filter(t => t.name !== req.params.name);
      return db.tags;
    });
    broadcastChange('tags_update', tags);
    res.json(tags);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Feedback Endpoints
app.get('/feedback', (req, res) => {
  const db = loadDb();
  res.json(db.feedback || []);
});

app.post('/feedback', async (req, res) => {
  try {
    const { rating, customerName, tableNumber, sessionId, comment } = req.body;
    const feedbackList = await executeDbAction(db => {
      const feedback = db.feedback || [];
      feedback.push({
        id: 'fb_' + Date.now(),
        rating,
        customerName: customerName || 'Guest',
        tableNumber,
        sessionId,
        comment: comment || '',
        createdAt: new Date().toISOString()
      });
      db.feedback = feedback;
      return feedback;
    });
    broadcastChange('feedback_update', feedbackList);
    res.json({ success: true, feedback: feedbackList });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Feedback Endpoints
app.get('/feedback', (req, res) => {
  const db = loadDb();
  res.json(db.feedback || []);
});

app.post('/feedback', async (req, res) => {
  try {
    const { rating, customerName, tableNumber, sessionId, comment } = req.body;
    const feedbackList = await executeDbAction(db => {
      const feedback = db.feedback || [];
      feedback.push({
        id: 'fb_' + Date.now(),
        rating,
        customerName: customerName || 'Guest',
        tableNumber,
        sessionId,
        comment: comment || '',
        createdAt: new Date().toISOString()
      });
      db.feedback = feedback;
      return feedback;
    });
    broadcastChange('feedback_update', feedbackList);
    res.json({ success: true, feedback: feedbackList });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Stock Recharge
app.patch('/products/:id/recharge', async (req, res) => {
  try {
    const updated = await executeDbAction(db => {
      const products = db.products || [];
      const idx = products.findIndex(p => String(p.id) === String(req.params.id));
      if (idx !== -1) {
        products[idx].stock = (products[idx].stock || 0) + parseInt(req.body.amount);
        db.products = products;
        return products[idx];
      }
      return null;
    });
    if (updated) {
      broadcastChange('product_update', updated);
      res.json(updated);
    } else res.status(404).json({ error: 'Product not found' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Create HTTP server
const httpServer = http.createServer(app);

// Create WebSocket server
const wss = new WebSocket.Server({ server: httpServer });
const clients = new Set();

function broadcastChange(type, data) {
  const message = JSON.stringify({
    type: type,
    data: data,
    timestamp: new Date().toISOString()
  });

  clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(message);
      } catch (err) {
        console.error('[WebSocket] Error sending to client:', err.message);
        clients.delete(client);
      }
    }
  });

  if (clients.size > 0) {
    console.log(`[WebSocket] Change broadcast (${type}) to ${clients.size} client(s)`);
  }
}

// Watch db.json for external changes
let watchTimeout;
fs.watch(dbFilePath, (eventType, filename) => {
  clearTimeout(watchTimeout);
  watchTimeout = setTimeout(() => {
    try {
      const db = loadDb();
      broadcastChange('dbchange', db); // External edits still send full state
      console.log(`[Watch] db.json changed - broadcasting full state`);
    } catch (err) {
      console.error('[Watch] Error:', err.message);
    }
  }, 300);
});

// WebSocket connection handler
wss.on('connection', (ws) => {
  console.log(`[WebSocket] New client connected. Total: ${clients.size + 1}`);
  clients.add(ws);

  // Send initial db state
  try {
    const db = loadDb();
    ws.send(JSON.stringify({
      type: 'init',
      data: db,
      timestamp: new Date().toISOString()
    }));
  } catch (err) {
    console.error('[WebSocket] Error sending init:', err.message);
  }

  ws.on('close', () => {
    clients.delete(ws);
    console.log(`[WebSocket] Client disconnected. Total: ${clients.size}`);
  });

  ws.on('error', (err) => {
    console.error('[WebSocket] Client error:', err.message);
    clients.delete(ws);
  });
});

// Start server
const PORT = process.env.PORT || 3000;
httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`\n[✓ Server] Started on http://localhost:${PORT}`);
  console.log(`[✓ WebSocket] Ready on ws://localhost:${PORT}`);
  console.log(`[✓ Watch] Monitoring db.json for changes\n`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('[Server] Shutting down...');
  wss.clients.forEach(ws => ws.close());
  httpServer.close();
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('\n[Server] Shutting down...');
  wss.clients.forEach(ws => ws.close());
  httpServer.close();
  process.exit(0);
});

/**
 * Robust Background Archiver
 * Runs every 10 seconds to move "paid" or "canceled" items to history after 30s.
 */


function startArchiver() {
  console.log('[Archiver] Background worker started');
  setInterval(async () => {
    try {
      await executeDbAction(async db => {
        const orders = db.orders || [];
        const history = db.history || [];
        const products = db.products || [];
        let changed = false;
        const ARCHIVE_DELAY_MS = 30000;
        const now = Date.now();

        for (let oIdx = orders.length - 1; oIdx >= 0; oIdx--) {
          const order = orders[oIdx];
          let orderChanged = false;

          for (let iIdx = order.items.length - 1; iIdx >= 0; iIdx--) {
            const item = order.items[iIdx];
            if (!['paid', 'canceled'].includes(item.status)) continue;
            if (!item.statusAt) continue;

            const lastStatusChange = new Date(item.statusAt).getTime();
            if (now - lastStatusChange < ARCHIVE_DELAY_MS) continue;

            if (item.status === 'paid') {
              console.log(`[Archiver] Archiving PAID item: ${item.name} for Table ${order.tableNumber}`);
              history.push({
                ...item,
                tableNumber: order.tableNumber,
                sessionId: order.sessionId,
                customerName: order.customerName,
                archivedAt: new Date().toISOString()
              });


              // Stock was already reduced at order placement.
            } else if (item.status === 'canceled') {
              // Return stock for canceled items
              const prodIdx = products.findIndex(p => String(p.id) === String(item.id));
              if (prodIdx !== -1) {
                products[prodIdx].stock = (products[prodIdx].stock || 0) + (item.qty || 1);
                broadcastChange('product_update', products[prodIdx]);
              }
              console.log(`[Archiver] Removing CANCELED item: ${item.name} (Stock returned)`);
            }
            order.items.splice(iIdx, 1);
            orderChanged = true;
            changed = true;
          }

          if (orderChanged) {
            if (order.items.length === 0) {
              orders.splice(oIdx, 1);
              broadcastChange('order_delete', { id: order.id });
            } else broadcastChange('order_update', order);
          }
        }

        if (changed) {
          db.orders = orders;
          db.history = history;
          db.products = products;
          broadcastChange('history_update', history);
          console.log(`[Archiver] Cleanup completed at ${new Date().toLocaleTimeString()}`);
        }
      });
    } catch (err) { console.error('[Archiver] Error:', err.message); }
  }, 10000);
}

startArchiver();
