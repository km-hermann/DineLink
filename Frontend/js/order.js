let products = [];
// incremental render / pagination settings
const pageSizeOrders = 50;
let ordersPage = 1;
const renderedNodes = new Map(); // id -> DOM node
let loadMoreOrdersBtn = null;

// backend host is configured in js/config.js
let lastOrdersHash = null; // used to detect backend changes

function getTableNumber() {
  let tableNumber = localStorage.getItem("tableNumber");
  if (tableNumber) {
    return tableNumber;
  } else {
    tableNumber = Math.floor(Math.random() * 100 - 1 + 1);
    localStorage.setItem("tableNumber", tableNumber);
    return tableNumber;
  }
}

const tableNumber = getTableNumber();
const sessionId = getSessionId();
const customerNameRaw = localStorage.getItem("customerName");
let customerNameDisplay = "Customer";
try {
  // Try parsing in case it's a JSON string, otherwise use raw
  customerNameDisplay = customerNameRaw ? (customerNameRaw.startsWith('"') ? JSON.parse(customerNameRaw) : customerNameRaw) : "Customer";
} catch (e) {
  customerNameDisplay = customerNameRaw || "Customer";
}

document.getElementById("orderTitle").innerHTML = `Table ${tableNumber} | ${customerNameDisplay}`;

function fetchDataFromDb() {
  fetch(getBackendUrl(`/orders/${tableNumber}/${sessionId}`))
    .then((response) => {
      console.log(response);
      if (!response.ok) {
        openErrorPopUp1();
        console.log("Network response was not ok");
      }
      return response.json();
    })
    .then((data) => {
      const items = data.items || [];
      try {
        const newHash = JSON.stringify(items);
        if (newHash !== lastOrdersHash) {
          lastOrdersHash = newHash;
          products = items;
          renderItems();
        } else {
          // no change
        }
      } catch (e) {
        // fallback: always render if serialization fails
        products = items;
        renderItems();
      }
    })
    .catch((error) => {
      openErrorPopUp2();
      console.log("There has been a problem with your fetch operation:", error);
    });
}
fetchDataFromDb();

// Initialize WebSocket for real-time order updates
function initWebSocket() {
  const ws = connectWebSocket({
    onopen: () => {
      console.log('[WebSocket] Connected to backend for live order updates');
    },
    onmessage: (event) => {
      try {
        const message = JSON.parse(event.data);
        if (message.type === 'order_update') {
          const order = message.data;
          if (String(order.id) === `${tableNumber}_${sessionId}`) {
            const newHash = JSON.stringify(order.items);
            if (newHash !== lastOrdersHash) {
              lastOrdersHash = newHash;
              products = order.items;
              renderItems();
              if (window.showNotification) showNotification('Order status updated!', 'info');
            }
          }
        } else if (message.type === 'order_delete') {
          if (String(message.data.id) === `${tableNumber}_${sessionId}`) {
            products = [];
            renderItems();
          }
        } else if (message.type === 'dbchange' || message.type === 'init') {
          if (message.data && Array.isArray(message.data.orders)) {
            const tableOrders = message.data.orders.find(o => String(o.id) === `${tableNumber}_${sessionId}`);
            if (tableOrders) {
              const newHash = JSON.stringify(tableOrders.items);
              if (newHash !== lastOrdersHash) {
                lastOrdersHash = newHash;
                products = tableOrders.items;
                renderItems();
              }
            }
          }
        }
      } catch (err) {
        console.error('[WebSocket] Message parsing error:', err);
      }
    },
    onerror: (err) => {
      console.error('[WebSocket] Connection error:', err);
    },
    onclose: () => {
      console.log('[WebSocket] Disconnected. Attempting reconnect in 3s...');
      setTimeout(initWebSocket, 3000);
    }
  });
}

initWebSocket();

const ordertList = document.getElementById("orderContainer");
const orderSummary = document.getElementById("summary");

function ensureLoadMoreOrdersButton() {
  if (!loadMoreOrdersBtn) {
    loadMoreOrdersBtn = document.createElement("button");
    loadMoreOrdersBtn.className = "loadMoreButton";
    loadMoreOrdersBtn.textContent = "Load more orders";
    loadMoreOrdersBtn.addEventListener("click", () => {
      ordersPage += 1;
      renderItems();
    });
    ordertList.insertAdjacentElement("afterend", loadMoreOrdersBtn);
  }
}

function createOrderElement(product) {
  const div = document.createElement("div");
  div.className = "orderItem";
  div.dataset.id = product.orderId; // Unique Order Item ID

  const itemInfo = document.createElement("div");
  itemInfo.className = "itemInfo";

  const img = document.createElement("img");
  img.className = "itemImage";
  img.src = product.image;
  img.alt = product.name || "";
  img.loading = "lazy";
  img.width = 60;
  img.height = 60;

  const itemDetails = document.createElement("div");
  itemDetails.className = "itemDetails";

  const itemName = document.createElement("div");
  itemName.className = "itemName";
  itemName.textContent = product.name;

  const itemDetail = document.createElement("div");
  itemDetail.className = "itemDetail";
  itemDetail.textContent = `Qty: ${product.qty}`;

  itemDetails.appendChild(itemName);
  itemDetails.appendChild(itemDetail);

  // Progress Stepper
  const stepper = createStepperHTML(product.status);

  itemInfo.appendChild(img);
  itemInfo.appendChild(itemDetails);
  itemInfo.appendChild(stepper);

  const itemPrice = document.createElement("div");
  itemPrice.className = "itemPrice";
  itemPrice.textContent = `${product.price}CFA`;

  const btn = document.createElement("div");
  btn.className = "action-container";
  btn.id = `actions-${product.orderId}`;

  updateItemActions(btn, product);

  div.appendChild(itemInfo);
  div.appendChild(itemPrice);
  div.appendChild(btn);

  return div;
}

function createStepperHTML(status) {
  const stepper = document.createElement("div");
  stepper.className = "status-stepper";

  const steps = ["pending", "cooking", "ready", "served", "awaiting_cash", "paid"];
  const currentIdx = steps.indexOf(status);

  steps.forEach((step, idx) => {
    const stepDiv = document.createElement("div");
    stepDiv.className = "step";

    // Logic: 
    // - If index is less than current status index, it's completed.
    // - If index matches current status index, it's active.
    const isCompleted = idx < currentIdx || (status === "paid" && idx === currentIdx);
    const isActive = idx === currentIdx && status !== "paid";

    if (isCompleted) {
      stepDiv.classList.add("completed");
    } else if (isActive) {
      stepDiv.classList.add("active");
    }

    stepDiv.innerHTML = `
      <div class="step-circle"></div>
      <div class="step-line"></div>
      <span class="step-label">${step}</span>
    `;
    stepper.appendChild(stepDiv);
  });

  return stepper;
}

const deliveryTimers = new Map(); // orderId -> timeoutId

function updateItemActions(container, item) {

  container.innerHTML = '';

  // Clear existing timer if any
  if (deliveryTimers.has(item.orderId)) {
    clearTimeout(deliveryTimers.get(item.orderId));
    deliveryTimers.delete(item.orderId);
  }

  if (item.status === 'ready') {
    // Show "Ready" status initially
    const statusBtn = document.createElement("button");
    statusBtn.className = "statusButton ready";
    statusBtn.innerHTML = `<svg class="anim-ready" xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg> Ready`;
    container.appendChild(statusBtn);

    // Set 15s timer to show prompt
    const timerId = setTimeout(() => {
      container.innerHTML = `
        <div class="received-prompt">
          <p>Received?</p>
          <div class="prompt-btns">
            <button class="btn-yes" onclick="confirmItemDelivery('${item.orderId}')">Yes</button>
            <button class="btn-no" onclick="handleNotReceived('${item.orderId}')">No</button>
          </div>
        </div>
      `;
    }, 15000);
    deliveryTimers.set(item.orderId, timerId);

  } else if (item.status === 'served') {
    const statusBtn = document.createElement("button");
    statusBtn.className = "statusButton served";
    statusBtn.innerHTML = `<svg class="anim-delivered" xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg> Served`;
    container.appendChild(statusBtn);

  } else if (item.status === 'awaiting_cash') {
    const statusBtn = document.createElement("button");
    statusBtn.className = "statusButton awaiting_cash";
    statusBtn.textContent = "Awaiting Cash";
    container.appendChild(statusBtn);

  } else if (item.status === 'paid') {
    container.innerHTML = `
      <div class="paid-success">
        <svg class="checkmark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 52 52">
          <circle class="checkmark__circle" cx="26" cy="26" r="25" fill="none"/>
          <path class="checkmark__check" fill="none" d="M14.1 27.2l7.1 7.2 16.7-16.8"/>
        </svg>
        <span class="paid-text">Paid</span>
      </div>
    `;

  } else if (item.status === 'canceled') {
    container.innerHTML = `<span class="canceled-status">Order Canceled</span>`;

  } else {
    // Regular status button (Pending/Cooking)
    const statusBtn = document.createElement("button");
    statusBtn.className = `statusButton ${item.status || "pending"}`;

    // Create SVG based on status
    let svgIcon = '';
    if (item.status === 'canceled') {
      svgIcon = '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>';
    } else if (item.status === 'cooking') {
      svgIcon = `<svg class="anim-cooking" xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path class="fire fire-1" d="M12 22c-1-1-1-3-0.5-4 1.5 1 1 3 2.5 4-2 2-4-2-2 0Z" />
        <path class="fire fire-2" d="M8 22c-1-1-1-3-0.5-4 1.5 1 1 3 2.5 4-2 2-4-2-2 0Z" />
        <path class="fire fire-3" d="M16 22c-1-1-1-3-0.5-4 1.5 1 1 3 2.5 4-2 2-4-2-2 0Z" />
        <path class="stove" d="M4 11h16c0 0 0 7-8 7s-8-7-8-7z" />
        <path class="stove" d="M2 11h2M20 11h2" />
        <path class="pot-lid" d="M6 11c0-3 2-5 6-5s6 2 6 5" />
        <path class="steam-1" d="M9 6Q9 4 9 2" />
        <path class="steam-2" d="M12 6Q12 4 12 2" />
        <path class="steam-3" d="M15 6Q15 4 15 2" />
      </svg>`;
    } else if (item.status === 'served') {
      svgIcon = '<svg class="anim-delivered" xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 17h20v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-2z"/><path d="M6 13l3-3 3 3 3-3 3 3M4 17V13a8 8 0 0 1 16 0v4"/></svg>';
    } else if (item.status === 'awaiting_cash') {
      svgIcon = '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>';
    } else { // pending
      svgIcon = '<svg class="anim-pending" xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>';
    }

    statusBtn.innerHTML = `${svgIcon} ${item.status || "pending"}`;
    container.appendChild(statusBtn);

    // If pending, show client-side cancel button
    if (item.status === 'pending') {
      const cancelBtn = document.createElement("button");
      cancelBtn.className = "client-cancel-btn";
      cancelBtn.textContent = "Cancel";
      cancelBtn.onclick = () => handleClientCancel(item);
      container.appendChild(cancelBtn);
    }
  }
}

async function handleClientCancel(item) {
  const popup = document.getElementById('cancelPopup');
  const confirmBtn = document.getElementById('confirmCancelBtn');
  const text = document.getElementById('cancelText');

  if (!popup || !confirmBtn) return;

  text.textContent = `Are you sure you want to cancel your ${item.name}?`;
  popup.style.display = 'block';
  document.getElementById('cancelPopupContent').classList.add('openPopup');

  // Set up confirmation handler
  confirmBtn.onclick = async () => {
    closeCancelPopUp();
    try {
      const res = await fetch(getBackendUrl(`/orders/${tableNumber}_${sessionId}/item/${item.orderId}`), {
        method: 'DELETE'
      });
      if (res.ok) {
        if (window.showNotification) showNotification('Order canceled successfully.', 'success');
      } else {
        const err = await res.json();
        if (window.showNotification) showNotification(err.error || 'Failed to cancel', 'danger');
      }
    } catch (err) {
      console.error('Cancel failed:', err);
    }
  };
}

window.closeCancelPopUp = () => {
  const p = document.getElementById('cancelPopup');
  if (p) {
    document.getElementById('cancelPopupContent').classList.remove('openPopup');
    setTimeout(() => p.style.display = 'none', 300);
  }
};

async function confirmItemDelivery(orderItemId) {
  try {
    const resp = await fetch(getBackendUrl('/orders/confirm-delivery'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tableId: `${tableNumber}_${sessionId}`,
        orderItemId: orderItemId
      })
    });

    if (resp.ok) {
      if (window.showNotification) showNotification('Confirmed. Enjoy your meal!', 'success');
    }
  } catch (err) {
    console.error('Confirmation failed:', err);
  }
}

function handleNotReceived(orderItemId) {
  if (window.showNotification) showNotification('Waitstaff notified. Please wait a moment.', 'info');
}

async function handlePaid(item) {
  if (window.showNotification) {
    showNotification('Please request the bill and pay cash with staff.', 'info');
  }
}

function renderItems() {
  if (products.length === 0) {
    ordertList.innerHTML = `
      <div class="no-orders-container">
        <svg class="no-orders-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#ddd" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/>
        </svg>
        <div class="no-orders">
          <h2>No orders yet</h2>
          <p>Your culinary journey starts here. Add some items to your cart!</p>
        </div>
      </div>
    `;
    if (orderSummary) orderSummary.textContent = "";
    removeGlobalPayButton();
    return;
  }

  // If we were showing the "no orders" message, we need to clear it first
  if (ordertList.querySelector('.no-orders')) {
    ordertList.innerHTML = "";
    renderedNodes.clear();
  }

  // determine which items to show
  const maxItems = ordersPage * pageSizeOrders;
  const itemsToShow = products.slice(0, maxItems);
  const idsToShow = new Set(itemsToShow.map((p) => `${p.orderId}`));

  // update or create nodes for itemsToShow
  for (const product of itemsToShow) {
    const id = `${product.orderId}`; // USE orderId AS KEY
    if (renderedNodes.has(id)) {
      // update existing node
      const node = renderedNodes.get(id);
      const img = node.querySelector(".itemImage");
      const name = node.querySelector(".itemName");
      const qty = node.querySelector(".itemDetail");
      const price = node.querySelector(".itemPrice");
      const statusBtn = node.querySelector(".statusButton");
      const statusImg = statusBtn && statusBtn.querySelector("img");
      if (img && img.src !== product.image) img.src = product.image;
      if (name) name.textContent = product.name;
      if (qty) qty.textContent = `Qty: ${product.qty}`;
      if (price) price.textContent = `${product.price}CFA`;

      // Update cancel reason if present
      let reasonNode = node.querySelector(".cancel-reason");
      if (product.status === 'canceled' && product.cancelReason) {
        if (!reasonNode) {
          reasonNode = document.createElement("div");
          reasonNode.className = "cancel-reason";
          node.querySelector(".itemDetails").appendChild(reasonNode);
        }
        reasonNode.textContent = `Reason: ${product.cancelReason}`;
      } else if (reasonNode) {
        reasonNode.remove();
      }

      if (statusBtn) {
        statusBtn.className = `statusButton ${product.status || ""}`;
        statusBtn.innerHTML = `${product.status || "pending"}`;

        // Create SVG based on status
        let svgIcon = '';
        if (product.status === 'canceled') {
          svgIcon = '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>';
        } else if (product.status === 'cooking') {
          svgIcon = `<svg class="anim-cooking" xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path class="fire fire-1" d="M12 22c-1-1-1-3-0.5-4 1.5 1 1 3 2.5 4-2 2-4-2-2 0Z" />
            <path class="fire fire-2" d="M8 22c-1-1-1-3-0.5-4 1.5 1 1 3 2.5 4-2 2-4-2-2 0Z" />
            <path class="fire fire-3" d="M16 22c-1-1-1-3-0.5-4 1.5 1 1 3 2.5 4-2 2-4-2-2 0Z" />
            <path class="stove" d="M4 11h16c0 0 0 7-8 7s-8-7-8-7z" />
            <path class="stove" d="M2 11h2M20 11h2" />
            <path class="pot-lid" d="M6 11c0-3 2-5 6-5s6 2 6 5" />
            <path class="steam-1" d="M9 6Q9 4 9 2" />
            <path class="steam-2" d="M12 6Q12 4 12 2" />
            <path class="steam-3" d="M15 6Q15 4 15 2" />
          </svg>`;
        } else if (product.status === 'ready') {
          svgIcon = '<svg class="anim-ready" xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>';
        } else if (product.status === 'served') {
          svgIcon = '<svg class="anim-delivered" xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>';
        } else if (product.status === 'awaiting_cash') {
          svgIcon = '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>';
        } else {
          svgIcon = '<svg class="anim-pending" xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>';
        }

        statusBtn.innerHTML = `${svgIcon} ${product.status || "pending"}`;
      }

      // Update Stepper
      const oldStepper = node.querySelector(".status-stepper");
      if (oldStepper) {
        const newStepper = createStepperHTML(product.status);
        oldStepper.replaceWith(newStepper);
      }
    } else {
      const newNode = createOrderElement(product);
      ordertList.appendChild(newNode);
      renderedNodes.set(id, newNode);
    }
  }

  // Update existing actions in render loop
  for (const product of itemsToShow) {
    const container = document.getElementById(`actions-${product.orderId}`);
    if (container) updateItemActions(container, product);
  }

  // remove nodes that are no longer in the slice
  for (const [id, node] of Array.from(renderedNodes.entries())) {
    if (!idsToShow.has(id)) {
      node.remove();
      renderedNodes.delete(id);
    }
  }

  // Update Global Pay Button visibility
  updateGlobalPayButton();

  // toggle load more button
  if (products.length > maxItems) {
    ensureLoadMoreOrdersButton();
    loadMoreOrdersBtn.style.display = "inline-block";
  } else if (loadMoreOrdersBtn) {
    loadMoreOrdersBtn.style.display = "none";
  }
}

/**
 * Global Payment Flow Helpers
 */

function updateGlobalPayButton() {
  const allReceived = products.length > 0 && products.every(p => p.status === 'served' || p.status === 'awaiting_cash' || p.status === 'paid' || p.status === 'canceled');
  const hasUnpaid = products.some(p => p.status === 'served');

  if (allReceived && hasUnpaid) {
    showGlobalPayButton();
  } else {
    removeGlobalPayButton();
  }
}

function showGlobalPayButton() {
  let btnContainer = document.getElementById('globalPayContainer');
  if (!btnContainer) {
    btnContainer = document.createElement('div');
    btnContainer.id = 'globalPayContainer';
    btnContainer.className = 'pay-bill-container';
    btnContainer.innerHTML = `
      <button class="global-pay-btn" onclick="openPaymentModal()">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"></line><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path></svg>
        Request Bill
      </button>
    `;
    ordertList.insertAdjacentElement('afterend', btnContainer);
  }
}

function removeGlobalPayButton() {
  const btnContainer = document.getElementById('globalPayContainer');
  if (btnContainer) btnContainer.remove();
}

function openPaymentModal() {
  const modal = document.getElementById('paymentModal');
  const billItems = document.getElementById('billItems');
  const billTotal = document.getElementById('billTotal');

  if (!modal || !billItems || !billTotal) return;

  billItems.innerHTML = '';
  let total = 0;

  products.forEach(item => {
    if (item.status === 'served') {
      const itemRow = document.createElement('div');
      itemRow.className = 'bill-item';
      itemRow.innerHTML = `
        <div class="bill-item-info">
          <span class="bill-item-name">${item.name}</span>
          <span class="bill-item-qty">Quantity: ${item.qty}</span>
        </div>
        <span class="bill-item-price">${item.price * item.qty}CFA</span>
      `;
      billItems.appendChild(itemRow);
      total += (item.price * item.qty);
    }
  });

  billTotal.textContent = `${total}CFA`;
  modal.classList.add('show');
  document.getElementById('paymentModalContent').classList.add('openPopup');
}

window.closePaymentModal = () => {
  const modal = document.getElementById('paymentModal');
  if (modal) {
    document.getElementById('paymentModalContent').classList.remove('openPopup');
    setTimeout(() => modal.classList.remove('show'), 300);
  }
};

async function handlePayBill() {
  const unpaidItems = products.filter(p => p.status === 'served');
  if (unpaidItems.length === 0) return;

  try {
    const res = await fetch(getBackendUrl('/orders/request-bill'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tableId: `${tableNumber}_${sessionId}` })
    });
    const data = await res.json();

    if (res.ok) {
      if (window.showNotification) showNotification('Bill requested. Please pay cash at the counter.', 'success');
      closePaymentModal();
    } else {
      if (window.showNotification) showNotification(data.error || 'Could not request the bill.', 'danger');
    }
  } catch (err) {
    console.error('Bill request failed:', err);
    if (window.showNotification) showNotification('Connection error. Please try again.', 'danger');
  }
}

// initial render (if products loaded synchronously)
renderItems();

// Show cart count if there are items in localStorage on page load
(function showCartCountOnLoad() {
  const cartCount = document.getElementById("cartCount");
  if (!cartCount) return;
  const storageItems = localStorage.getItem("cart");
  if (storageItems) {
    const items = JSON.parse(storageItems);
    const cartCountValue = items.reduce((acc, item) => acc + item.qty, 0);
    if (cartCountValue > 0) {
      cartCount.textContent = `${cartCountValue}`;
      cartCount.style.display = "flex";
    } else {
      cartCount.style.display = "none";
    }
  } else {
    cartCount.style.display = "none";
  }
})();

/**
 * Global helpers for popups
 */
let popup1 = document.getElementById("errorPopup1");
let popup2 = document.getElementById("errorPopup2");
let popup1Content = document.getElementById("popup1Content");
let popup2Content = document.getElementById("popup2Content");

function openErrorPopUp1() {
  if (popup1) {
    popup1.classList.add("show");
    document.getElementById("errorPopup1Content").classList.add("openPopup");
  }
}

function openErrorPopUp2() {
  if (popup2) {
    popup2.classList.add("show");
    document.getElementById("errorPopup2Content").classList.add("openPopup");
  }
}

function closeErrorPopUp1() {
  if (popup1) {
    document.getElementById("errorPopup1Content").classList.remove("openPopup");
    setTimeout(() => popup1.classList.remove("show"), 300);
  }
}

function closeErrorPopUp2() {
  if (popup2) {
    document.getElementById("errorPopup2Content").classList.remove("openPopup");
    setTimeout(() => popup2.classList.remove("show"), 300);
  }
}

/**
 * --- Rating Modal Logic ---
 */
let currentRating = 0;

function openRatingModal() {
  const modal = document.getElementById("ratingModal");
  if (modal) {
    modal.classList.add("show");
    document.getElementById("ratingModalContent").classList.add("openPopup");
    // Reset stars and comment
    currentRating = 0;
    document.getElementById("ratingComment").value = '';
    updateStars(0);
  }
}

function closeRatingModal() {
  const modal = document.getElementById("ratingModal");
  if (modal) {
    document.getElementById("ratingModalContent").classList.remove("openPopup");
    setTimeout(() => modal.classList.remove("show"), 300);
  }
}

function updateStars(rating) {
  const stars = document.querySelectorAll(".star-rating .star");
  stars.forEach((star, index) => {
    if (index < rating) {
      star.classList.add('active');
    } else {
      star.classList.remove('active');
    }
  });
}

document.addEventListener("DOMContentLoaded", () => {
  const stars = document.querySelectorAll(".star-rating .star");
  stars.forEach((star) => {
    star.addEventListener("mouseover", function () {
      const val = parseInt(this.getAttribute("data-value"));
      stars.forEach((s, idx) => {
        if (idx < val) s.classList.add("hover");
        else s.classList.remove("hover");
      });
    });

    star.addEventListener("mouseout", function () {
      stars.forEach(s => s.classList.remove("hover"));
    });

    star.addEventListener("click", function () {
      currentRating = parseInt(this.getAttribute("data-value"));
      updateStars(currentRating);
    });
  });
});

async function submitRating() {
  if (currentRating === 0) {
    if (window.showNotification) showNotification('Please select a star rating first.', 'danger');
    return;
  }

  const comment = document.getElementById("ratingComment").value.trim();

  try {
    const res = await fetch(getBackendUrl('/feedback'), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rating: currentRating,
        comment: comment,
        customerName: window.userName || localStorage.getItem('userName') || 'Guest',
        tableNumber: tableNumber,
        sessionId: sessionId
      })
    });

    if (res.ok) {
      if (window.showNotification) showNotification('Thank you for your feedback!', 'success');
      closeRatingModal();
    } else {
      if (window.showNotification) showNotification('Failed to submit feedback.', 'danger');
    }
  } catch (err) {
    console.error("Feedback submit error:", err);
    if (window.showNotification) showNotification('Connection error.', 'danger');
  }
}
