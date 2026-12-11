let editingId = null;

// Stable rendering storage
const renderedOrders = new Map(); // orderId -> DOM node
const renderedInventory = new Map(); // productId -> DOM node
const renderedTopProducts = new Map(); // productName -> DOM node
let tags = [];
let feedbacks = [];
let serviceRequests = [];
let adminAudioContext = null;

function unlockAdminAudio() {
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor) return;
    if (!adminAudioContext) adminAudioContext = new AudioContextConstructor();
    if (adminAudioContext.state === 'suspended') adminAudioContext.resume().catch(() => {});
}

function playAdminBeep(kind = 'pending') {
    if (!adminAudioContext || adminAudioContext.state !== 'running') return;
    const now = adminAudioContext.currentTime;
    const oscillator = adminAudioContext.createOscillator();
    const gain = adminAudioContext.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(kind === 'service' ? 660 : 520, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(kind === 'service' ? 0.22 : 0.16, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + (kind === 'service' ? 0.5 : 0.3));
    oscillator.connect(gain);
    gain.connect(adminAudioContext.destination);
    oscillator.start(now);
    oscillator.stop(now + (kind === 'service' ? 0.5 : 0.3));
}

window.addEventListener('pointerdown', unlockAdminAudio, { once: true, capture: true });
window.addEventListener('keydown', unlockAdminAudio, { once: true, capture: true });

// Initialization
document.addEventListener('DOMContentLoaded', () => {
    const adminUser = sessionStorage.getItem('adminUser');
    if (adminUser) {
        document.getElementById('adminName').textContent = adminUser;
    }

    setupTabSwitching();
    setupEventListeners();
    fetchInitialData();
    initWebSocket();
});

function setupTabSwitching() {
    const navItems = document.querySelectorAll('.nav-item');
    const tabs = document.querySelectorAll('.tab-content');
    const tabTitle = document.getElementById('tabTitle');

    navItems.forEach(item => {
        item.addEventListener('click', () => {
            const targetTab = item.dataset.tab;

            // Update UI
            navItems.forEach(i => i.classList.remove('active'));
            tabs.forEach(t => t.classList.remove('active'));

            item.classList.add('active');
            document.getElementById(`${targetTab}Tab`).classList.add('active');
            tabTitle.textContent = item.textContent.trim();

            // Refresh relevant tab
            renderTab(targetTab);
        });
    });
}

function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

function setupEventListeners() {
    // Search for inventory
    const debouncedInventorySearch = debounce((e) => {
        renderInventory(e.target.value);
    }, 250);

    document.getElementById('inventorySearch').addEventListener('input', debouncedInventorySearch);

    // Search for orders
    const debouncedOrderSearch = debounce((e) => {
        renderOrders(e.target.value);
    }, 250);

    document.getElementById('orderSearch').addEventListener('input', debouncedOrderSearch);

    // Product form
    document.getElementById('productForm').addEventListener('submit', (e) => {
        e.preventDefault();
        saveProduct();
    });
    // Cancel reason form
    document.getElementById('cancelReasonForm').addEventListener('submit', (e) => {
        e.preventDefault();
        handleCancelSubmit();
    });

    // Tag form
    document.getElementById('tagForm').addEventListener('submit', (e) => {
        e.preventDefault();
        handleTagSubmit();
    });
    const cashForm = document.getElementById('cashForm');
    if (cashForm) cashForm.addEventListener('submit', handleCashSubmit);
}

async function fetchInitialData() {
    try {
        const [pRes, oRes, hRes, tRes, fRes, sRes] = await Promise.all([
            fetch(getBackendUrl('/products')),
            fetch(getBackendUrl('/orders')),
            fetch(getBackendUrl('/history')),
            fetch(getBackendUrl('/tags')),
            fetch(getBackendUrl('/feedback')),
            fetch(getBackendUrl('/service-requests'))
        ]);

        products = await pRes.json();
        orders = await oRes.json();
        window.history_data = await hRes.json();
        tags = await tRes.json();
        feedbacks = await fRes.json();
        serviceRequests = sRes.ok ? await sRes.json() : [];

        renderTab('overview');
    } catch (err) {
        console.error('Error fetching dashboard data:', err);
        if (window.showNotification) showNotification('Failed to load data', 'danger');
    }
}

function initWebSocket() {
    connectWebSocket({
        onopen: (event) => {
            if (event && event.target) {
                event.target.send(JSON.stringify({ type: 'subscribe', scope: 'kitchen' }));
            }
        },
        onresync: () => {
            fetchInitialData();
        },
        onStatusChange: (status, details) => {
            const dot = document.getElementById('connStatus');
            if (!dot) return;

            // Remove all possible status classes
            dot.classList.remove('online', 'offline', 'connecting');

            // Map status to class and tooltip
            if (status === 'open') {
                dot.classList.add('online');
                dot.dataset.tooltip = 'Connected';
            } else if (status === 'connecting') {
                dot.classList.add('connecting');
                dot.dataset.tooltip = details || 'Connecting...';
            } else {
                dot.classList.add('offline');
                dot.dataset.tooltip = details || 'Offline - Retrying...';
            }
        },
        onmessage: (event) => {
            try {
                const message = JSON.parse(event.data);
                if (message.rev) window.dineLinkRevision = message.rev;
                let changed = false;

                if (message.type === 'order_update') {
                    const existing = orders.find(o => String(o.id) === String(message.data.id));
                    const hasNewPendingItem = message.data.items && message.data.items.some(item =>
                        item.status === 'pending' &&
                        (!existing || !existing.items.some(oldItem => oldItem.orderId === item.orderId))
                    );
                    const idx = orders.findIndex(o => String(o.id) === String(message.data.id));
                    if (idx !== -1) orders[idx] = message.data;
                    else orders.push(message.data);
                    if (hasNewPendingItem) playAdminBeep('pending');
                    changed = true;
                } else if (message.type === 'order_delete') {
                    orders = orders.filter(o => String(o.id) !== String(message.data.id));
                    changed = true;
                } else if (message.type === 'product_update') {
                    const idx = products.findIndex(p => String(p.id) === String(message.data.id));
                    if (idx !== -1) products[idx] = message.data;
                    else products.push(message.data);
                    changed = true;
                } else if (message.type === 'product_delete') {
                    products = products.filter(p => String(p.id) !== String(message.data.id));
                    changed = true;
                } else if (message.type === 'history_update') {
                    window.history_data = message.data;
                    changed = true;
                } else if (message.type === 'tags_update') {
                    tags = message.data;
                    changed = true;
                } else if (message.type === 'feedback_update') {
                    feedbacks = message.data;
                    changed = true;
                } else if (message.type === 'service_request_update') {
                    const idx = serviceRequests.findIndex(request => String(request.id) === String(message.data.id));
                    if (idx !== -1) serviceRequests[idx] = message.data;
                    else serviceRequests.push(message.data);
                    if (message.data.status === 'open') playAdminBeep('service');
                    changed = true;
                }

                if (changed) {
                    const activeTab = document.querySelector('.nav-item.active').dataset.tab;
                    renderTab(activeTab);
                    if (activeTab !== 'overview') calculateOverviewStats();
                }
            } catch (err) { console.error('WS Error:', err); }
        }
    });
}

// Rendering Logic
function renderTab(tabName) {
    switch (tabName) {
        case 'overview': renderOverview(); break;
        case 'orders': renderOrders(); break;
        case 'inventory': renderInventory(); break;
        case 'history': renderHistory(); break;
        case 'tags': renderTags(); break;
    }
}

// 1. OVERVIEW
function renderOverview() {
    calculateOverviewStats();
    renderStockAlerts();
}

function calculateOverviewStats() {
    let totalRevenue = 0;
    let activeCount = 0;
    let itemsSold = 0;
    const productSales = {};

    // 1. Stats from Live Orders
    orders.forEach(order => {
        if (!order.items) return;
        order.items.forEach(item => {
            if (!['paid', 'canceled'].includes(item.status)) {
                activeCount++;
            }
        });
    });

    const activeOrdersBadge = document.getElementById('activeOrdersCount-badge');
    if (activeCount > 0) {
        activeOrdersBadge.style.display = "block";
        activeOrdersBadge.textContent = activeCount;
    } else {
        activeOrdersBadge.style.display = "none";
    }

    // 2. Stats from History
    const history = window.history_data || [];
    history.forEach(item => {
        totalRevenue += (item.price || 0);
        itemsSold += (item.qty || 1);
        productSales[item.name] = (productSales[item.name] || 0) + (item.qty || 1);
    });

    // Update Top Stats
    const totalRevEl = document.getElementById('totalRevenue');
    const activeOrdersEl = document.getElementById('activeOrdersCount');
    const totalItemsEl = document.getElementById('totalItemsSold');

    if (totalRevEl) totalRevEl.textContent = `${totalRevenue.toLocaleString()} CFA`;
    if (activeOrdersEl) activeOrdersEl.textContent = activeCount;
    if (totalItemsEl) totalItemsEl.textContent = itemsSold.toLocaleString();

    if (document.getElementById('revenueTrend')) document.getElementById('revenueTrend').textContent = 'All-time';
    if (document.getElementById('itemsSoldTrend')) document.getElementById('itemsSoldTrend').textContent = 'All-time';

    // Render Product Performance Progress Bars
    const sortedProducts = Object.entries(productSales)
        .sort((a, b) => b[1] - a[1]);

    const topList = document.getElementById('topProductsList');
    if (topList) {
        topList.innerHTML = sortedProducts.length ? '' : '<p class="empty-msg">No sales data available yet.</p>';

        if (sortedProducts.length > 0) {
            const maxQty = sortedProducts[0][1];
            sortedProducts.forEach(([name, qty]) => {
                const percentage = (qty / maxQty) * 100;
                const div = document.createElement('div');
                div.className = 'top-product-item';
                div.innerHTML = `
                    <div class="p-header">
                        <span class="p-name">${name}</span>
                        <span class="p-qty">${qty} sold</span>
                    </div>
                    <div class="p-progress-bg">
                        <div class="p-progress-fill" style="width: ${percentage}%"></div>
                    </div>
                `;
                topList.appendChild(div);
            });
        }
    }

    // Render Recent Feedbacks & Average Rating
    let totalRating = 0;
    feedbacks.forEach(f => totalRating += f.rating);
    const avgRating = feedbacks.length ? (totalRating / feedbacks.length).toFixed(1) : 0;

    if (document.getElementById('avgRating')) {
        document.getElementById('avgRating').textContent = avgRating;
    }

    const feedbackListEl = document.getElementById('recentFeedbackList');
    if (feedbackListEl) {
        feedbackListEl.innerHTML = '';
        const recentFeedbacks = [...feedbacks].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 6);

        if (recentFeedbacks.length === 0) {
            feedbackListEl.innerHTML = '<p class="empty-msg">No feedback available.</p>';
        } else {
            recentFeedbacks.forEach(fb => {
                const div = document.createElement('div');
                div.className = 'feedback-card';
                div.innerHTML = `
                    <div class="feedback-header">
                        <span class="feedback-name">${fb.customerName || 'Guest'} (Table ${fb.tableNumber})</span>
                        <span class="feedback-date">${new Date(fb.createdAt).toLocaleDateString()}</span>
                    </div>
                    <div class="feedback-stars">${'★'.repeat(fb.rating)}${'☆'.repeat(5 - fb.rating)}</div>
                    ${fb.comment ? `<div class="feedback-comment">"${fb.comment}"</div>` : ''}
                `;
                feedbackListEl.appendChild(div);
            });
        }
    }
}

// 2. LIVE ORDERS
function getOpenServiceRequestMarkup(orderId) {
    const openRequests = serviceRequests.filter(request =>
        request.status === 'open' && String(request.tableId) === String(orderId)
    );
    if (!openRequests.length) return '';

    return openRequests.map(request => `
        <div class="service-request-alert" role="alert">
            <div>
                <strong>${request.type === 'missing' ? 'Item missing / not received' : 'Waiter requested'}</strong>
                ${request.orderItemId ? `<span>For item: ${request.orderItemId.slice(-6)}</span>` : ''}
            </div>
            <button type="button" onclick="resolveServiceRequest('${request.id}')">Acknowledge</button>
        </div>
    `).join('');
}

async function resolveServiceRequest(requestId) {
    try {
        const res = await fetch(getBackendUrl(`/orders/service-request/${requestId}/resolve`), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: '{}'
        });
        if (res.ok && window.showNotification) showNotification('Service request acknowledged', 'success');
    } catch (err) {
        console.error('Could not acknowledge service request:', err);
    }
}

function renderOrders(filter = '') {
    const container = document.getElementById('adminOrdersList');

    const activeOrders = orders.filter(o =>
        o.items && o.items.length > 0 &&
        (String(o.id).toLowerCase().includes(filter.toLowerCase()))
    ).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    if (!activeOrders.length) {
        container.innerHTML = '<div class="empty-state">No active orders.</div>';
        renderedOrders.clear();
        return;
    }

    // Remove any previously shown empty state
    if (container.querySelector('.empty-state')) container.innerHTML = '';

    const activeIds = new Set(activeOrders.map(o => String(o.id)));

    activeOrders.forEach(order => {
        const orderId = String(order.id);
        const itemsToShow = order.items;

        const totalItems = itemsToShow.reduce((acc, item) => acc + item.qty, 0);
        const totalPrice = itemsToShow.reduce((acc, item) => acc + item.price, 0);

        if (renderedOrders.has(orderId)) {
            // Update existing section
            const section = renderedOrders.get(orderId);
            const grid = section.querySelector('.itemsGrid');
            const summary = section.querySelector('.table-summary');
            const meta = section.querySelector('.header-meta');
            const orderTime = new Date(order.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

            grid.innerHTML =
                getOpenServiceRequestMarkup(orderId) +
                itemsToShow.map(item => createOrderItemHTML(item, orderId)).join('');
            if (summary) summary.innerHTML = `<span>${totalItems} items</span> • <strong>${totalPrice.toLocaleString()} CFA</strong>`;
            if (meta) meta.innerHTML = `
                <span class="order-time-stamp">#${orderId.slice(-4)}</span>
                <span class="order-clock">🕒 ${orderTime}</span>
            `;

            // CRITICAL: Re-append to container to maintain correct visual sort order
            container.appendChild(section);
        } else {
            const tableSection = document.createElement('div');
            tableSection.className = 'tableSection';
            tableSection.dataset.id = orderId;

            const cName = order.customerName || (order.items[0] && order.items[0].customerName) || 'Guest';
            const displayLabel = `${cName} • Table ${order.tableNumber}`;
            const orderTime = new Date(order.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

            tableSection.innerHTML = `
                <div class="tableCardHeader">
                    <div class="header-left">
                        <h3 class="tableHeader">${displayLabel}</h3>
                        <div class="header-meta">
                            <span class="order-time-stamp">#${orderId.slice(-4)}</span>
                            <span class="order-clock">🕒 ${orderTime}</span>
                        </div>
                    </div>
                    <div class="table-summary">
                        <span>${totalItems} items</span> • <strong>${totalPrice.toLocaleString()} CFA</strong>
                    </div>
                </div>
                <div class="itemsGrid">
                    ${getOpenServiceRequestMarkup(orderId)}
                    ${itemsToShow.map(item => createOrderItemHTML(item, orderId)).join('')}
                </div>
            `;
            container.appendChild(tableSection);
            renderedOrders.set(orderId, tableSection);
        }
    });

    // Cleanup old orders
    for (const [id, node] of renderedOrders.entries()) {
        if (!activeIds.has(id)) {
            node.remove();
            renderedOrders.delete(id);
        }
    }
}

function createOrderItemHTML(item, parentOrderId) {
    const isCanceled = item.status === 'canceled';
    const isPaid = item.status === 'paid';

    const statusIcons = {
        'pending': '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>',
        'cooking': '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 13.8a4.41 4.41 0 0 1 0-7.6l4-2.2a4.41 4.41 0 0 1 4.4 0l4 2.2a4.41 4.41 0 0 1 0 7.6l-4 2.2a4.41 4.41 0 0 1-4.4 0Z"></path><path d="M12 2v2"></path><path d="M12 20v2"></path><path d="m20 9 2 1"></path><path d="m2 14 2 1"></path><path d="m20 15 2-1"></path><path d="m2 10 2-1"></path></svg>',
        'ready': '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>',
        'served': '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="3" width="15" height="13"></rect><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon><circle cx="5.5" cy="18.5" r="2.5"></circle><circle cx="18.5" cy="18.5" r="2.5"></circle></svg>',
        'awaiting_cash': '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/></svg>'
    };

    const currentIcon = statusIcons[item.status] || '';

    return `
        <div class="orderItem ${isCanceled ? 'canceled' : ''} ${item.status}">
            <div class="itemInfo">
                <div class="img-wrapper">
                    <img src="${item.image}" alt="">
                    ${isCanceled ? '<div class="canceled-overlay">✕</div>' : ''}
                </div>
                <div class="itemDetails">
                    <div class="itemName">${item.name}</div>
                    <div class="itemMeta">
                        <span class="itemQty">Qty: ${item.qty}</span>
                        ${item.cancelReason ? `<span class="cancel-reason">Reason: ${item.cancelReason}</span>` : ''}
                    </div>
                </div>
            </div>
            <div class="itemActions">
                <div class="itemPrice">${(item.price).toLocaleString()} CFA</div>
                <div class="status-controls">
                    ${isPaid
            ? '<button class="statusButton paid" disabled>PAID</button>'
            : isCanceled
                ? '<button class="statusButton canceled" disabled>CANCELED</button>'
                : `<button type="button" class="statusButton ${item.status}" onclick="changeItemStatus('${item.orderId}')">
                                ${currentIcon}
                                 <span>${item.status}</span>
                               </button>`
        }
        ${item.status === 'awaiting_cash'
            ? `<button type="button" class="statusButton" onclick="openCashModal('${parentOrderId}')">Record Cash</button>`
            : ''}
        ${(!isPaid && !isCanceled && item.status !== 'served' && item.status !== 'awaiting_cash') ? `<button class="admin-cancel-btn" onclick="openCancelModal('${parentOrderId}', '${item.orderId}')" title="Cancel Item">✕</button>` : ''}
                </div>
            </div>
        </div>
    `;
}

function openCancelModal(orderId, orderItemId) {
    document.getElementById('cancelOrderId').value = orderId;
    document.getElementById('cancelItemId').value = orderItemId;
    document.getElementById('cancelOrderModal').classList.add('show');
}

function closeCancelModal() {
    document.getElementById('cancelOrderModal').classList.remove('show');
}

async function handleCancelSubmit() {
    const orderId = document.getElementById('cancelOrderId').value;
    const orderItemId = document.getElementById('cancelItemId').value;
    const reason = document.getElementById('cancelReasonSelect').value;

    try {
        const res = await fetch(getBackendUrl(`/orders/${orderId}/item/${orderItemId}/cancel`), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason })
        });
        if (res.ok) {
            closeCancelModal();
            if (window.showNotification) showNotification('Order item canceled', 'success');
        }
    } catch (err) {
        console.error('Cancel failed:', err);
    }
}

async function changeItemStatus(orderItemId) {
    const order = orders.find(o => o.items.some(i => i.orderId.toString() === orderItemId.toString()));
    if (!order) return;

    const item = order.items.find(i => i.orderId.toString() === orderItemId.toString());
    let nextStatus = item.status;
    if (item.status === 'pending') nextStatus = 'cooking';
    else if (item.status === 'cooking') nextStatus = 'ready';
    else if (item.status === 'ready') nextStatus = 'served';
    else if (item.status === 'served') return;
    else if (item.status === 'awaiting_cash') return;

    try {
        const res = await fetch(getBackendUrl(`/orders/${order.id}/item/${orderItemId}`), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: nextStatus })
        });
        if (res.ok && window.showNotification) showNotification('Status updated', 'success');
    } catch (err) { console.error('Status update failed:', err); }
}

// 3. INVENTORY
function renderInventory(filter = '') {
    const container = document.getElementById('inventoryList');

    const filtered = products.filter(p => p.name.toLowerCase().includes(filter.toLowerCase()));
    const filteredIds = new Set(filtered.map(p => String(p.id)));

    filtered.forEach(p => {
        const id = String(p.id);
        if (renderedInventory.has(id)) {
            const node = renderedInventory.get(id);
            // Update existing card
            node.querySelector('img').src = p.image;
            node.querySelector('h4').textContent = p.name;
            node.querySelector('.inv-cat').textContent = p.category;
            node.querySelector('.inv-stock strong').textContent = p.stock;
            node.querySelector('.inv-price').textContent = `${p.price} CFA`;
        } else {
            const div = document.createElement('div');
            div.className = `inventory-card ${p.stock <= 0 ? 'out-of-stock' : p.stock <= 5 ? 'low-stock' : ''}`;
            div.dataset.id = id;
            div.innerHTML = `
                <img src="${p.image}" alt="${p.name}">
                <div class="inv-info">
                    <h4>${p.name}</h4>
                    <p class="inv-cat">${p.category}</p>
                    <p class="inv-stock">Stock: <strong>${p.stock}</strong></p>
                    <p class="inv-price">${p.price} CFA</p>
                    ${p.tags ? `<div class="inv-tags">${p.tags.map(t => `<span class="tag-pill">${t}</span>`).join('')}</div>` : ''}
                </div>
                <div class="inv-actions">
                    <button type="button" class="recharge-btn" onclick="rechargeStock('${id}')">Recharge</button>
                    <button type="button" onclick="editProduct('${id}')">Edit</button>
                    <button type="button" class="delete" onclick="removeItem('${id}')">Delete</button>
                </div>
            `;
            container.appendChild(div);
            renderedInventory.set(id, div);
        }
    });

    // Cleanup
    for (const [id, node] of renderedInventory.entries()) {
        if (!filteredIds.has(id)) {
            node.remove();
            renderedInventory.delete(id);
        }
    }
}

function openAddProductModal() {
    editingId = null;
    document.getElementById('modalTitle').textContent = 'Add New Product';
    document.getElementById('productForm').reset();
    document.getElementById('pId').value = '';
    updateTagsSelectionGrid([]);
    document.getElementById('productModal').classList.add('show');
}

function closeProductModal() {
    document.getElementById('productModal').classList.remove('show');
}

function editProduct(id) {
    const p = products.find(prod => String(prod.id) === String(id));
    if (!p) return;

    editingId = id;
    document.getElementById('modalTitle').textContent = `Edit: ${p.name}`;
    document.getElementById('pId').value = p.id;
    document.getElementById('pName').value = p.name;
    document.getElementById('pPrice').value = p.price;
    document.getElementById('pCategory').value = p.category || 'Main Course';
    document.getElementById('pStock').value = p.stock;
    document.getElementById('pImage').value = p.image;
    document.getElementById('pDescription').value = p.description || '';
    updateTagsSelectionGrid(p.tags || []);

    document.getElementById('productModal').classList.add('show');
}

function updateTagsSelectionGrid(selectedTags) {
    const container = document.getElementById('pTagsContainer');
    container.innerHTML = tags.map(tag => `
        <label class="tag-checkbox">
            <input type="checkbox" name="productTags" value="${tag.name}" ${selectedTags.includes(tag.name) ? 'checked' : ''}>
            <span class="tag-label">${tag.name}</span>
        </label>
    `).join('');
}

async function rechargeStock(id) {
    const amount = prompt("How many items would you like to add to stock?");
    if (amount === null || amount === "" || isNaN(amount)) return;

    try {
        const res = await fetch(getBackendUrl(`/products/${id}/recharge`), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ amount: parseInt(amount) })
        });
        if (res.ok && window.showNotification) showNotification('Stock recharged', 'success');
    } catch (err) { console.error('Recharge failed:', err); }
}

async function saveProduct() {
    const selectedTags = Array.from(document.querySelectorAll('input[name="productTags"]:checked')).map(cb => cb.value);
    const productData = {
        name: document.getElementById('pName').value,
        price: parseFloat(document.getElementById('pPrice').value),
        category: document.getElementById('pCategory').value,
        stock: parseInt(document.getElementById('pStock').value),
        image: document.getElementById('pImage').value,
        description: document.getElementById('pDescription').value,
        tags: selectedTags,
        cookingTime: 15 // Default
    };

    const url = editingId ? getBackendUrl(`/products/${editingId}`) : getBackendUrl('/products');
    const method = editingId ? 'PATCH' : 'POST';

    try {
        const res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(productData)
        });
        if (res.ok) {
            closeProductModal();
            if (window.showNotification) showNotification(editingId ? 'Updated' : 'Created', 'success');
        }
    } catch (err) { console.error('Save failed:', err); }
}

async function removeItem(id) {
    if (!confirm('Are you sure you want to delete this?')) return;
    try {
        const res = await fetch(getBackendUrl(`/products/${id}`), { method: 'DELETE' });
        if (res.ok && window.showNotification) showNotification('Deleted', 'success');
    } catch (err) { console.error('Delete failed:', err); }
}

// 4. HISTORY
function renderHistory() {
    const body = document.getElementById('historyBody');
    body.innerHTML = '';

    const history = window.history_data || [];

    // Sort by date newest first
    const sortedHistory = [...history].sort((a, b) => new Date(b.paidAt || b.orderTime) - new Date(a.paidAt || a.orderTime));

    if (sortedHistory.length === 0) {
        body.innerHTML = '<tr><td colspan="6" style="text-align:center;">No history found.</td></tr>';
        return;
    }

    let lastDate = null;

    sortedHistory.forEach(item => {
        const itemDate = new Date(item.paidAt || item.orderTime);
        const dateString = itemDate.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

        // Add a date header row if the date changes
        if (dateString !== lastDate) {
            const headerRow = document.createElement('tr');
            headerRow.className = 'history-date-row';
            headerRow.innerHTML = `
                <td colspan="6" class="history-date-header">
                    <div class="date-header-content">
                        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
                        <span>${dateString}</span>
                    </div>
                </td>
            `;
            body.appendChild(headerRow);
            lastDate = dateString;
        }

        // Look up feedback matching the order's session (if it exists)
        const feedback = feedbacks.find(f => f.sessionId === item.sessionId);
        let feedbackHtml = '<span style="color:#aaa; font-style:italic;">No rating</span>';
        if (feedback) {
            const stars = '★'.repeat(feedback.rating) + '☆'.repeat(5 - feedback.rating);
            const tooltip = feedback.comment ? ` title="${feedback.comment.replace(/"/g, '&quot;')}"` : '';
            feedbackHtml = `<span class="history-stars"${tooltip}>${stars}</span>`;
        }

        const row = document.createElement('tr');
        const time = itemDate.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
        row.innerHTML = `
            <td>${time}</td>
            <td>Table ${item.tableNumber}</td>
            <td class="history-customer">${item.customerName || 'Guest'}</td>
            <td>${item.name} (x${item.qty})</td>
            <td><strong>${item.price.toLocaleString()} CFA</strong></td>
            <td>${feedbackHtml}</td>
        `;
        body.appendChild(row);
    });
}

// 5. TAGS
function renderTags() {
    const container = document.getElementById('tagsList');
    container.innerHTML = '';

    if (tags.length === 0) {
        container.innerHTML = '<p class="empty-msg">No custom tags yet.</p>';
        return;
    }

    tags.forEach(tag => {
        const div = document.createElement('div');
        div.className = 'tag-card';
        div.innerHTML = `
            <span class="tag-name">${tag.name}</span>
            <button class="delete-tag" onclick="deleteTag('${tag.name}')">×</button>
        `;
        container.appendChild(div);
    });
}

function openAddTagModal() {
    document.getElementById('tagName').value = '';
    document.getElementById('tagModal').classList.add('show');
}

function closeTagModal() {
    document.getElementById('tagModal').classList.remove('show');
}

async function handleTagSubmit() {
    const name = document.getElementById('tagName').value.trim();
    if (!name) return;

    try {
        const res = await fetch(getBackendUrl('/tags'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        });
        if (res.ok) {
            closeTagModal();
            if (window.showNotification) showNotification('Tag created', 'success');
        }
    } catch (err) { console.error('Tag creation failed:', err); }
}

async function deleteTag(name) {
    if (!confirm(`Are you sure you want to delete tag "${name}"?`)) return;
    try {
        const res = await fetch(getBackendUrl(`/tags/${name}`), { method: 'DELETE' });
        if (res.ok && window.showNotification) showNotification('Tag deleted', 'success');
    } catch (err) { console.error('Tag deletion failed:', err); }
}

function openCashModal(orderId) {
    const order = orders.find(o => String(o.id) === String(orderId));
    if (!order) return;
    const amountDue = order.items
        .filter(item => item.status === 'awaiting_cash')
        .reduce((total, item) => total + ((item.lineTotal || item.price * item.qty) || 0), 0);

    document.getElementById('cashOrderId').value = orderId;
    document.getElementById('cashAmountDue').textContent = `${amountDue.toLocaleString()} CFA`;
    document.getElementById('cashAmountReceived').value = amountDue;
    document.getElementById('cashChange').textContent = '0 CFA';
    document.getElementById('cashModal').classList.add('show');
}

function closeCashModal() {
    document.getElementById('cashModal').classList.remove('show');
}

function updateCashChange() {
    const orderId = document.getElementById('cashOrderId').value;
    const order = orders.find(o => String(o.id) === String(orderId));
    if (!order) return;
    const amountDue = order.items
        .filter(item => item.status === 'awaiting_cash')
        .reduce((total, item) => total + ((item.lineTotal || item.price * item.qty) || 0), 0);
    const received = Math.max(0, parseInt(document.getElementById('cashAmountReceived').value, 10) || 0);
    document.getElementById('cashChange').textContent = `${Math.max(0, received - amountDue).toLocaleString()} CFA`;
}

async function handleCashSubmit(event) {
    event.preventDefault();
    const orderId = document.getElementById('cashOrderId').value;
    const amountReceived = parseInt(document.getElementById('cashAmountReceived').value, 10);
    if (!Number.isInteger(amountReceived) || amountReceived < 0) return;

    const idempotencyKey = `cash_${orderId}_${Date.now()}`;
    try {
        const res = await fetch(getBackendUrl('/orders/pay'), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Idempotency-Key': idempotencyKey
            },
            body: JSON.stringify({
                tableId: orderId,
                amountReceived,
                idempotencyKey
            })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to record payment');

        closeCashModal();
        if (window.showNotification) {
            showNotification(`Cash recorded. Change: ${data.changeGiven.toLocaleString()} CFA`, 'success');
        }
    } catch (err) {
        if (window.showNotification) showNotification(err.message, 'danger');
    }
}

function renderStockAlerts() {
    const container = document.getElementById('stockAlertsList');
    container.innerHTML = '';

    const lowStock = products.filter(p => p.stock <= 5);
    if (lowStock.length === 0) {
        container.innerHTML = '<p class="empty-msg">No stock alerts. All items well stocked!</p>';
        return;
    }

    lowStock.forEach(p => {
        const div = document.createElement('div');
        div.className = `stock-alert-item ${p.stock <= 0 ? 'critical' : ''}`;
        div.innerHTML = `
            <div class="alert-info">
                <strong>${p.name}</strong>
                <span>Stock: ${p.stock}</span>
            </div>
            <button onclick="rechargeStock('${p.id}')">Recharge</button>
        `;
        container.appendChild(div);
    });
}
