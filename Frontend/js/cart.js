(() => {
let products = [];
function setItemsFromLocalStorage() {
  const storageItems = localStorage.getItem(`cart`);
  if (!storageItems) {
    products = [];
    return;
  }

  try {
    const parsed = JSON.parse(storageItems);
    products = Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    products = [];
  }
}

// backend host configured in js/config.js; use getBackendUrl('/path')

setItemsFromLocalStorage();

let popUp = document.getElementById("popup");
let popUpContent = document.getElementById("popupContent");
let popUp2 = document.getElementById("popup2");
let popUpContent2 = document.getElementById("popup2Content");
let popUp3 = document.getElementById("popup3");
let popUpContent3 = document.getElementById("popup3Content");
let popUp4 = document.getElementById("popup4");
let popUpContent4 = document.getElementById("popup4Content");
let popUpSummary = document.getElementById("orderSummary");
let popUpTotal = document.getElementById("totalAmount");
let popUp3Summary = document.getElementById("orderSummary3");
let popUp3Total = document.getElementById("totalAmount3");
let getTableNumberModal = document.getElementById("getTableNumberModal");
let getTableNumContent = document.getElementById("getTableNumberContent");


function showTableNumberModal() {
  if (getTableNumberModal) {
    getTableNumberModal.classList.add("show");
    getTableNumContent.classList.add("openPopup");
    closePopUp();
  }
}

function handleCheckoutConfirm() {
  const tableNumber = localStorage.getItem('tableNumber');
  const customerName = localStorage.getItem('customerName');

  if (tableNumber && customerName) {
    // Already have details, proceed directly to order
    closePopUp();
    addToOrder();
  } else {
    // Need details, show modal
    showTableNumberModal();
  }
}

function confirmTableNumber() {
  const nameInput = document.getElementById('cName');
  const tableInput = document.getElementById('tNumber');
  const nameVal = nameInput.value.trim();
  const tableVal = tableInput.value.trim();

  if (!nameVal || !tableVal) {
    alert("Please enter both your name and table number");
    return;
  }

  localStorage.setItem('customerName', JSON.stringify(nameVal));
  localStorage.setItem('tableNumber', JSON.stringify(parseInt(tableVal)));

  if (window.setGuestOrderContext) window.setGuestOrderContext(tableVal);
  closeGetNumberModal();
  addToOrder();
}

const cartList = document.getElementById("cartContainer");
const subtotalEl = document.getElementById("subtotalAmount");
const countEl = document.getElementById("totalItemsCount");
const summaryTotalEl = document.getElementById("summaryTotal");
const cartCountHeader = document.getElementById("cartCount");

function renderItems() {
  setItemsFromLocalStorage();
  cartList.innerHTML = "";
  let totalPrice = 0;
  let totalQty = 0;

  if (products.length === 0) {
    const emptyCartContainer = document.getElementById("emptyCartImage");
    if (emptyCartContainer) emptyCartContainer.style.display = "flex";
    if (cartCountHeader) cartCountHeader.style.display = "none";

    // Hide summary card if empty
    const summarySection = document.getElementById("cartSummarySection");
    if (summarySection) summarySection.style.display = "none";
    return;
  }

  // Show summary section
  const summarySection = document.getElementById("cartSummarySection");
  if (summarySection) summarySection.style.display = "block";

  const emptyCartContainer = document.getElementById("emptyCartImage");
  if (emptyCartContainer) emptyCartContainer.style.display = "none";

  for (let product of products) {
    totalPrice += (product.price || 0) * (product.qty || 1);
    totalQty += product.qty;

    const div = document.createElement("div");
    div.className = "cartItem";
    div.innerHTML = `
      <img class="itemImage" src="${product.image}" alt="${product.name}">
      <div class="itemInfo">
        <div class="itemName">${product.name}</div>
        <div class="itemQty">
          <button class="reduceBtn qtyBtn" onclick="reduceQuantity('${product.id}')" aria-label="Decrease">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"></line></svg>
          </button>
          <div class="qtyValue" data-id="${product.id}">${product.qty}</div>
          <button class="addBtn qtyBtn" onclick="addQuantity('${product.id}')" aria-label="Increase">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
          </button>
        </div>
      </div>
      <div class="itemPrice">
        <div class="linePrice" data-id="${product.id}">${Math.round((product.price || 0) * (product.qty || 1)).toLocaleString()} CFA</div>
      </div>
      <div class="buttons">
        <button class="removeButton" onclick="removeCartItem('${product.id}')" title="Remove from cart">
          <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
          </svg>
        </button>
      </div>
    `;
    cartList.appendChild(div);
  }

  // Update Summary Card
  if (subtotalEl) subtotalEl.textContent = `${totalPrice.toLocaleString()} CFA`;
  if (countEl) countEl.textContent = totalQty;
  if (summaryTotalEl) summaryTotalEl.textContent = `${totalPrice.toLocaleString()} CFA`;
  if (cartCountHeader) {
    cartCountHeader.textContent = totalQty;
    cartCountHeader.style.display = "block";
  }
}
renderItems();

function removeCartItem(productId) {
  const storageItems = localStorage.getItem("cart");
  let items = storageItems ? JSON.parse(storageItems) : [];

  items = items.filter((item) => String(item.id) !== String(productId));

  localStorage.setItem("cart", JSON.stringify(items));
  setItemsFromLocalStorage();
  renderItems();
  // animate the qty value for the changed item
  animateQty(productId);
  // also animate the line total for the changed item
  const priceEl = document.querySelector(`.linePrice[data-id="${productId}"]`);
  if (priceEl) {
    priceEl.classList.remove("price-change");
    // force reflow
    void priceEl.offsetWidth;
    priceEl.classList.add("price-change");
    setTimeout(() => priceEl.classList.remove("price-change"), 500);
  }
}

function addQuantity(productId) {
  const storageItems = localStorage.getItem("cart");
  let items = storageItems ? JSON.parse(storageItems) : [];

  items = items.map((item) => {
    if (String(item.id) === String(productId)) {
      const prevQty = Number(item.qty || 0);
      const prevPrice = Number(item.price || 0);
      const unitPrice = prevQty > 0 ? prevPrice / prevQty : prevPrice || 0;
      const newQty = prevQty + 1;
      item.qty = newQty;
      item.price = unitPrice;
    }
    return item;
  });

  localStorage.setItem("cart", JSON.stringify(items));
  setItemsFromLocalStorage();
  renderItems();
  // animate the qty value for the changed item
  animateQty(productId);
  // also animate the line total for the changed item
  const priceEl = document.querySelector(`.linePrice[data-id="${productId}"]`);
  if (priceEl) {
    priceEl.classList.remove("price-change");
    // force reflow
    void priceEl.offsetWidth;
    priceEl.classList.add("price-change");
    setTimeout(() => priceEl.classList.remove("price-change"), 500);
  }
}

// animate quantity element briefly when qty changes
function animateQty(productId) {
  try {
    const el = document.querySelector(`.qtyValue[data-id="${productId}"]`);
    if (!el) return;
    el.classList.remove("qty-change");
    // force reflow so re-adding the class restarts animation reliably
    // eslint-disable-next-line no-unused-expressions
    void el.offsetWidth;
    el.classList.add("qty-change");
    setTimeout(() => el.classList.remove("qty-change"), 400);
  } catch (e) {
    // no-op if DOM not present
  }
}

function reduceQuantity(productId) {
  const storageItems = localStorage.getItem("cart");
  let items = storageItems ? JSON.parse(storageItems) : [];

  items = items
    .map((item) => {
      if (String(item.id) === String(productId)) {
        const prevQty = Number(item.qty || 1);
        const prevPrice = Number(item.price || 0);
        const unitPrice = prevQty > 0 ? prevPrice / prevQty : prevPrice || 0;
        const newQty = Math.max(0, prevQty - 1);
        item.qty = newQty;
        item.price = unitPrice;
      }
      return item;
    })
    .filter((item) => (item.qty || 0) > 0);

  localStorage.setItem("cart", JSON.stringify(items));
  setItemsFromLocalStorage();
  renderItems();
  // animate the qty and the line total for the changed item (if still present)
  animateQty(productId);
  const priceEl = document.querySelector(`.linePrice[data-id="${productId}"]`);
  if (priceEl) {
    priceEl.classList.remove("price-change");
    void priceEl.offsetWidth;
    priceEl.classList.add("price-change");
    setTimeout(() => priceEl.classList.remove("price-change"), 500);
  }
}

function addToOrder() {
  const cartItems = localStorage.getItem(`cart`);
  if (!cartItems) return;

  let items = JSON.parse(cartItems);
  const orderTimestamp = new Date().toISOString();

  const sessionId = getSessionId();
  const tableNumber = JSON.parse(localStorage.getItem('tableNumber'));
  const customerName = JSON.parse(localStorage.getItem('customerName'));

  if (!tableNumber || !customerName) {
    alert("Checkout details missing. Please try again.");
    showTableNumberModal();
    return;
  }

  // 1. Prepare Order Payload
  for (const item of items) {
    Object.assign(item, {
      orderId: 'item_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      status: "pending",
      statusAt: orderTimestamp,
      tableNumber: tableNumber,
      customerName: customerName,
      sessionId: sessionId,
      orderTime: orderTimestamp
    });
  }

  const orderPayLoad = {
    id: tableNumber + '_' + sessionId,
    tableNumber: tableNumber,
    customerName: customerName,
    sessionId: sessionId,
    items: items.map(item => ({
      id: item.id,
      qty: parseInt(item.qty, 10) || 1
    })),
  };

  let idempotencyKey = localStorage.getItem('orderIdempotencyKey');
  if (!idempotencyKey) {
    idempotencyKey = 'order_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    localStorage.setItem('orderIdempotencyKey', idempotencyKey);
  }
  orderPayLoad.idempotencyKey = idempotencyKey;

  // 2. Post Order (Stock logic moved to backend)
  fetch(getBackendUrl('/orders'), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Idempotency-Key": idempotencyKey
    },
    body: JSON.stringify(orderPayLoad),
  })
    .then((response) => {
      if (!response.ok) {
        return response.json().then(data => {
          throw new Error(data.error || "Order failed");
        });
      }

      localStorage.removeItem(`cart`);
      localStorage.removeItem('orderIdempotencyKey');
      products = [];
      renderItems();
      openPopUp2();
      if (window.showNotification) showNotification('Order placed successfully!', 'success');
    })
    .catch((error) => {
      console.error(error);
      alert(error.message || "Order could not be processed.");
    });
}

function emptyCart() {
  localStorage.removeItem(`cart`);
  products = [];
  renderItems();
  openPopUp4();
}

function openPopUp() {
  if (popUp) {
    popUp.classList.add("show");
    popUpContent.classList.add("openPopup");
    let totalPrice = 0;
    let totalQty = 0;
    for (let product of products) {
      totalPrice += (product.price || 0) * (product.qty || 1);
      totalQty += product.qty;
    }
    popUpSummary.textContent = `Total items: ${totalQty}`;
    popUpTotal.textContent = `Total: ${totalPrice} CFA`;
  }
}

function openPopUp2() {
  if (popUp2) {
    popUp2.classList.add("show");
    popUpContent2.classList.add("openPopup");
    closeGetNumberModal();
  }
}

function closePopUp() {
  if (popUpContent) {
    popUpContent.classList.remove("openPopup");
    setTimeout(() => popUp.classList.remove("show"), 300);
  }
}

function closePopUp2() {
  if (popUpContent2) {
    popUpContent2.classList.remove("openPopup");
    setTimeout(() => popUp2.classList.remove("show"), 300);
  }
}

function openPopUp3() {
  if (popUp3) {
    popUp3.classList.add("show");
    popUpContent3.classList.add("openPopup");
    let totalPrice = 0;
    let totalQty = 0;
    for (let product of products) {
      totalPrice += (product.price || 0) * (product.qty || 1);
      totalQty += product.qty;
    }
    popUp3Summary.textContent = `Total items: ${totalQty}`;
    popUp3Total.textContent = `Total: ${totalPrice} CFA`;
  }
}

function openPopUp4() {
  if (popUp4) {
    popUp4.classList.add("show");
    popUpContent4.classList.add("openPopup");
    closePopUp3()
    // Don't closePopUp3 here, close it explicitly before calling openPopUp4
  }
}

function closePopUp3() {
  if (popUpContent3) {
    popUpContent3.classList.remove("openPopup");
    popUp3.classList.remove("show");
  }
}

function closePopUp4() {
  if (popUpContent4) {
    popUpContent4.classList.remove("openPopup");
    setTimeout(() => popUp4.classList.remove("show"), 300);
  }
}

function closeGetNumberModal() {
  if (getTableNumContent) {
    getTableNumContent.classList.remove("openPopup");
    setTimeout(() => getTableNumberModal.classList.remove("show"), 300);
  }
}

window.cartView = { render: renderItems };
window.renderCart = renderItems;
window.removeCartItem = removeCartItem;
window.addQuantity = addQuantity;
window.reduceQuantity = reduceQuantity;
window.openPopUp = openPopUp;
window.closePopUp = closePopUp;
window.handleCheckoutConfirm = handleCheckoutConfirm;
window.confirmTableNumber = confirmTableNumber;
window.closeGetNumberModal = closeGetNumberModal;
window.closePopUp2 = closePopUp2;
window.openPopUp3 = openPopUp3;
window.emptyCart = emptyCart;
window.closePopUp3 = closePopUp3;
window.closePopUp4 = closePopUp4;
})();
