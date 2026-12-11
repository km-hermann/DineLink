let products = [];
let popularProducts = [];
let tags = [];
let currentCategory = "All";
let lastProductsHash = null;
let guestSocket = null;
let guestSocketDisconnected = false;

const pageSize = 20;
let currentPage = 1;
let loadMoreBtn = null;

async function fetchDataFromDb() {
  try {
    const [productsRes, historyRes, activeOrdersRes, tagsRes] = await Promise.all([
      fetch(getBackendUrl('/products')),
      fetch(getBackendUrl('/history')),
      fetch(getBackendUrl('/orders')),
      fetch(getBackendUrl('/tags'))
    ]);

    if (!productsRes.ok) throw new Error("Failed to fetch products");

    products = productsRes.ok ? await productsRes.json() : [];
    const history = historyRes.ok ? await historyRes.json() : [];
    const activeOrders = activeOrdersRes.ok ? await activeOrdersRes.json() : [];
    tags = tagsRes.ok ? await tagsRes.json() : [];

    // Calculate Popularity
    calculatePopularity(history, activeOrders);
    renderDiscoveryTabs();

    const dataStr = JSON.stringify(products);
    if (dataStr !== lastProductsHash) {
      lastProductsHash = dataStr;
      renderFoods(searchInput.value);
    }
  } catch (error) {
    openErrorPopUp2();
    console.error(error);
  }
}

function calculatePopularity(history, activeOrders) {
  const counts = {};

  // Aggregate from history (legacy orders)
  history.forEach(item => {
    counts[item.id] = (counts[item.id] || 0) + (item.qty || 1);
  });

  // Aggregate from active orders
  activeOrders.forEach(order => {
    order.items.forEach(item => {
      counts[item.id] = (counts[item.id] || 0) + (item.qty || 1);
    });
  });

  // Map back to products and sort
  popularProducts = Object.entries(counts)
    .map(([id, count]) => {
      const product = products.find(p => String(p.id) === String(id));
      return product ? { ...product, orderCount: count } : null;
    })
    .filter(p => p !== null)
    .sort((a, b) => b.orderCount - a.orderCount)
    .slice(0, 5);
}

fetchDataFromDb();
updateDynamicGreeting();

function updateDynamicGreeting() {
  const greetingEl = document.getElementById('dynamicGreeting');
  if (!greetingEl) return;
  const hour = new Date().getHours();
  let greeting = hour < 12 ? "Good Morning" : hour < 18 ? "Good Afternoon" : "Good Evening";
  let emoji = hour < 12 ? "✨" : hour < 18 ? "☀️" : "🌙";

  const rawName = localStorage.getItem('customerName');
  let userName = "DineLinker";
  if (rawName) {
    try {
      userName = JSON.parse(rawName);
    } catch (e) {
      userName = rawName;
    }
  }

  greetingEl.innerHTML = `${greeting}, <br>${userName} ${emoji}`;
}

// WebSocket for real-time stock and product updates
function initWebSocket() {
  const ws = connectWebSocket({
    onopen: () => {
      ws.send(JSON.stringify({
        type: 'subscribe',
        scope: 'table',
        tableId: `${JSON.parse(localStorage.getItem('tableNumber') || 'null')}_${getSessionId()}`
      }));
      if (guestSocketDisconnected) {
        guestSocketDisconnected = false;
        if (window.guestOrders) window.guestOrders.refresh();
      }
    },
    onclose: () => {
      guestSocketDisconnected = true;
    },
    onresync: () => {
      fetchDataFromDb();
      if (!guestSocketDisconnected && window.guestOrders) window.guestOrders.refresh();
    },
    onmessage: (event) => {
      try {
        const message = JSON.parse(event.data);
        if (message.rev) window.dineLinkRevision = message.rev;
        if (message.type === 'product_update') {
          const idx = products.findIndex(p => String(p.id) === String(message.data.id));
          if (idx !== -1) {
            products[idx] = message.data;
          } else {
            products.push(message.data);
          }
          renderFoods(searchInput.value);
        } else if (message.type === 'product_delete') {
          products = products.filter(p => String(p.id) !== String(message.data.id));
          renderFoods(searchInput.value);
        } else if (message.type === 'tags_update') {
          tags = message.data;
          renderDiscoveryTabs();
          renderFoods(searchInput.value);
        } else if (message.type === 'order_update' && window.handleGuestOrderUpdate) {
          window.handleGuestOrderUpdate(message.data);
        } else if (message.type === 'order_delete' && window.handleGuestOrderDelete) {
          window.handleGuestOrderDelete(message.data && message.data.id);
        }
      } catch (err) { console.error(err); }
    }
  });
  guestSocket = ws;
}
initWebSocket();

function showWelcomeModal() {
  const modal = document.getElementById('welcomeModal');
  if (modal) {
    modal.classList.add('show');
    document.body.style.overflow = 'hidden';
  }
}

function closeWelcomeModal() {
  const modal = document.getElementById('welcomeModal');
  if (modal) {
    modal.classList.remove('show');
    document.body.style.overflow = 'auto';
  }
}

function saveWelcomeDetails() {
  const nameInput = document.getElementById('welcomeName');
  const tableInput = document.getElementById('welcomeTable');
  const name = nameInput.value.trim();
  const table = tableInput.value.trim();

  if (!name || !table) {
    alert("Please enter both your name and table number to continue.");
    return;
  }

  if (window.guestAlerts) window.guestAlerts.activate();
  localStorage.setItem('customerName', JSON.stringify(name));
  localStorage.setItem('tableNumber', JSON.stringify(parseInt(table)));

  if (window.setGuestOrderContext) window.setGuestOrderContext(table);
  closeWelcomeModal();
  updateDynamicGreeting();
  if (guestSocket && guestSocket.readyState === WebSocket.OPEN) {
    guestSocket.send(JSON.stringify({
      type: 'subscribe',
      scope: 'table',
      tableId: `${parseInt(table, 10)}_${getSessionId()}`
    }));
  }
  if (window.showNotification) showNotification(`Welcome, ${name}! Enjoy your meal.`, 'success');
}

document.addEventListener('DOMContentLoaded', () => {
  const urlParams = new URLSearchParams(window.location.search);
  const forceWelcome = urlParams.get('welcome') === 'true';
  const hasDetails = localStorage.getItem('tableNumber');

  if (!hasDetails || forceWelcome) {
    // Clear query param without refreshing
    const newurl = window.location.protocol + "//" + window.location.host + window.location.pathname;
    window.history.pushState({ path: newurl }, '', newurl);

    showWelcomeModal();
  }
});


function filterCategory(category) {
  currentCategory = category;
  document.querySelectorAll('.tab-btn').forEach(btn => {
    const btnText = btn.textContent.trim();
    const isMatch = (category === 'All' && btnText === 'All') ||
      (category === 'Main Course' && btnText === 'Main Courses') ||
      (btnText === category);
    btn.classList.toggle('active', isMatch);
  });
  renderFoods(searchInput.value);
}

function renderDiscoveryTabs() {
  const container = document.getElementById('categoryTabs');
  if (!container) return;

  // Keep existing hardcoded categories for visuals
  // But clear any previous dynamic tags if we want to redraw
  const dynamicBtns = container.querySelectorAll('.dynamic-tag');
  dynamicBtns.forEach(b => b.remove());

  tags.forEach(tag => {
    const btn = document.createElement('button');
    btn.className = 'tab-btn dynamic-tag';
    btn.onclick = () => filterCategory(tag.name);

    // Simple icon for tags
    const icon = tag.name.startsWith('<')
      ? `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>`;

    btn.innerHTML = `${icon} ${tag.name}`;
    container.appendChild(btn);
  });
}

const foodList = document.getElementById("foodList");
const searchInput = document.getElementById("search");

function createFoodElement(product) {
  const isOutOfStock = product.stock <= 0;
  const div = document.createElement("div");
  div.className = "foodItem glass"; // Added glass class
  div.dataset.id = product.id;
  div.dataset.category = product.category || "Main Course";

  // On desktop, clicks on the image/body open modal. On mobile, the whole card (except button) opens modal.
  div.innerHTML = `
    <div class="card-inner" onclick="handleCardClick(event, '${product.id}')">
      <div class="price">${product.price} CFA</div>
      <img class="foodImage" src="${product.image}" alt="${product.name}" loading="lazy">
      <div class="card-content">
        <div class="foodTitle">${product.name}</div>
        <div class="meta-info">
          <div class="cooking-time">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
            ${product.cookingTime || '15'}m
          </div>
          <div class="stock-badge ${product.stock < 5 ? 'low' : ''}">
            ${isOutOfStock ? 'Out' : `${product.stock} left`}
          </div>
        </div>
      </div>
    </div>
  `;
  return div;
}

function handleCardClick(event, productId) {
  openProductModal(productId);
}

let modalCurrentQty = 1;
let activeModalProduct = null;

function openProductModal(productId) {
  const product = products.find(p => String(p.id) === String(productId));
  if (!product) return;

  activeModalProduct = product;
  const modal = document.getElementById('productModal');
  const details = document.getElementById('modalProductDetails');
  const isOutOfStock = product.stock <= 0;
  modalCurrentQty = 1;

  details.innerHTML = `
    <img class="modal-product-img" src="${product.image}" alt="${product.name}">
    <h2 class="modal-product-name">${product.name}</h2>
    <div class="meta-info">
       <div class="cooking-time">⏱️ ${product.cookingTime || '15'} mins</div>
       <div class="stock-badge ${product.stock < 5 ? 'low' : ''}">
          ${isOutOfStock ? 'Out of Stock' : `Available: ${product.stock}`}
       </div>
    </div>
    <p class="modal-product-desc">${product.description}</p>
    
    <div class="modal-qty-container" ${isOutOfStock ? 'style="display:none"' : ''}>
      <label>Quantity</label>
      <div class="modal-qty-tweaker">
        <button class="qty-btn" onclick="updateModalQty(-1)" aria-label="Decrease">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        </button>
        <span id="modalQtyDisplay">${modalCurrentQty}</span>
        <button class="qty-btn" onclick="updateModalQty(1)" aria-label="Increase">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        </button>
      </div>
    </div>

    <div class="modal-footer">
      <span class="modal-price" id="modalPriceDisplay">${(product.price * modalCurrentQty).toLocaleString()} CFA</span>
      <button class="addButton" ${isOutOfStock ? 'disabled' : ''} onclick="addToCart('${product.id}', modalCurrentQty); closeProductModal();">
        ${isOutOfStock ? 'Not Available' : 'Add To Cart'}
      </button>
    </div>
  `;

  modal.classList.add('show');
  document.body.style.overflow = 'hidden';
}

function updateModalQty(change) {
  if (!activeModalProduct) return;

  const newQty = modalCurrentQty + change;
  if (newQty < 1) return;
  if (newQty > activeModalProduct.stock) return;

  modalCurrentQty = newQty;
  document.getElementById('modalQtyDisplay').textContent = modalCurrentQty;
  document.getElementById('modalPriceDisplay').textContent = `${(activeModalProduct.price * modalCurrentQty).toLocaleString()} CFA`;
}

function closeProductModal() {
  const modal = document.getElementById('productModal');
  modal.classList.remove('show');
  document.body.style.overflow = 'auto';
}

function renderFoods(searchKey = "") {
  foodList.innerHTML = "";

  if (searchKey.trim() !== "") {
    // Only search results in grid mode
    foodList.className = "foodList";
    const filteredItems = products.filter(p => p.name.toLowerCase().includes(searchKey.toLowerCase()));
    filteredItems.forEach(p => foodList.appendChild(createFoodElement(p)));
    return;
  }

  // discovery mode (All or specific category)
  foodList.className = "sections-container";

  // 1. If a specific category or tag is selected
  if (currentCategory !== "All") {
    let catItems = [];

    // Check if it's a price tag, e.g. "< 1500"
    if (currentCategory.startsWith('<')) {
      const priceLimit = parseFloat(currentCategory.replace('<', '').trim());
      catItems = products.filter(p => p.price < priceLimit);
    } else {
      // It's either a main category or a custom tag
      catItems = products.filter(p =>
        p.category === currentCategory ||
        (p.tags && p.tags.includes(currentCategory))
      );
    }

    const resultsHeader = document.createElement("div");
    resultsHeader.className = "food-section";
    const iconMap = {
      "Main Course": `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2" /><path d="M7 2v20" /><path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7" /></svg>`,
      "Drinks": `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 8h1a4 4 0 1 1 0 8h-1" /><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z" /><line x1="6" y1="2" x2="6" y2="4" /><line x1="10" y1="2" x2="10" y2="4" /><line x1="14" y1="2" x2="14" y2="4" /></svg>`,
      "Fast Food": `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 11h.01" /><path d="M11 15h.01" /><path d="M16 16h.01" /><path d="m2 16 20 6-6-20A20 20 0 0 0 2 16" /><path d="M5.71 17.11a17.04 17.04 0 0 1 11.4-11.4" /></svg>`,
      "Desserts": `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8"/><path d="M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1"/><path d="M2 21h20"/><path d="M7 8v3"/><path d="M12 8v3"/><path d="M17 8v3"/><path d="M7 4h10v4H7z"/></svg>`,
      "Fruits": `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20.94c1.5 0 2.75 1.06 4 1.06 3 0 6-8 6-12.22A4.91 4.91 0 0 0 17 5c-2.22 0-4 1.44-5 2-1-.56-2.78-2-5-2a4.9 4.9 0 0 0-5 4.78C2 14 5 22 8 22c1.25 0 2.5-1.06 4-1.06Z"/><path d="M10 2c1 .5 2 2 2 5"/></svg>`
    };
    const icon = iconMap[currentCategory] || `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>`;

    resultsHeader.innerHTML = `
      <div class="section-header">
        <h2>${icon} ${currentCategory} Results</h2>
      </div>
      <div class="foodList" style="padding:0"></div>
    `;
    const grid = resultsHeader.querySelector(".foodList");
    catItems.forEach(p => grid.appendChild(createFoodElement(p)));
    foodList.appendChild(resultsHeader);

    // Add a separator for better UX
    const hr = document.createElement("hr");
    hr.style.opacity = "0.1";
    hr.style.margin = "20px 20px 40px";
    foodList.appendChild(hr);
  }

  // 2. "Popular Now" or "Featured" Fallback
  const hasPopular = popularProducts.length > 0;
  const popularIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>`;
  const featuredIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>`;
  const popularTitle = hasPopular ? `${popularIcon} Popular Now` : `${featuredIcon} Featured Selection`;
  const itemsToDisplay = hasPopular ? popularProducts : products.slice(0, 5);

  foodList.appendChild(createFoodSection(popularTitle, itemsToDisplay));

  // 3. Section for EVERY created tag
  tags.forEach(tag => {
    // Skip if it's the current selected category or a price filter
    if (tag.name === currentCategory || tag.name.startsWith('<')) return;

    const tagItems = products.filter(p => p.tags && p.tags.includes(tag.name));
    if (tagItems.length > 0) {
      const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>`;
      foodList.appendChild(createFoodSection(`${icon} ${tag.name}`, tagItems));
    }
  });

  // 4. Dynamic Category Hubs (Horizontal)
  const categories = [...new Set(products.map(p => p.category))];
  const categoryIcons = {
    "Main Course": `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2" /><path d="M7 2v20" /><path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7" /></svg>`,
    "Drinks": `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 8h1a4 4 0 1 1 0 8h-1" /><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z" /><line x1="6" y1="2" x2="6" y2="4" /><line x1="10" y1="2" x2="10" y2="4" /><line x1="14" y1="2" x2="14" y2="4" /></svg>`,
    "Fast Food": `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M5 12a2 2 0 0 0-2-2V8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0-2 2"/><path d="M3 12v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"/><path d="M9 20v-8h6v8"/></svg>`,
    "Desserts": `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8"/><path d="M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1"/><path d="M2 21h20"/><path d="M7 8v3"/><path d="M12 8v3"/><path d="M17 8v3"/><path d="M7 4h10v4H7z"/></svg>`,
    "Fruits": `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20.94c1.5 0 2.75 1.06 4 1.06 3 0 6-8 6-12.22A4.91 4.91 0 0 0 17 5c-2.22 0-4 1.44-5 2-1-.56-2.78-2-5-2a4.9 4.9 0 0 0-5 4.78C2 14 5 22 8 22c1.25 0 2.5-1.06 4-1.06Z"/><path d="M10 2c1 .5 2 2 2 5"/></svg>`
  };

  categories.forEach(cat => {
    // Skip the currently selected category to avoid direct duplication at the top
    if (cat === currentCategory) return;

    const catItems = products.filter(p => p.category === cat);
    if (catItems.length > 0) {
      const icon = categoryIcons[cat] || `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>`;
      foodList.appendChild(createFoodSection(`${icon} ${cat}`, catItems));
    }
  });

  // 5. "More for You" (Final Grid)
  const finalHeader = document.createElement("div");
  finalHeader.className = "food-section";
  finalHeader.innerHTML = `
    <div class="section-header">
      <h2>✨ More Discoveries</h2>
    </div>
    <div class="foodList" style="padding:0"></div>
  `;
  const grid = finalHeader.querySelector(".foodList");
  products.forEach(p => grid.appendChild(createFoodElement(p)));
  foodList.appendChild(finalHeader);
}

function createFoodSection(title, items) {
  const section = document.createElement("div");
  section.className = "food-section";

  const header = document.createElement("div");
  header.className = "section-header";
  header.innerHTML = `<h2>${title}</h2>`;

  const scroller = document.createElement("div");
  scroller.className = "horizontal-scroller";

  items.forEach(product => {
    scroller.appendChild(createFoodElement(product));
  });

  section.appendChild(header);
  section.appendChild(scroller);
  return section;
}

searchInput.addEventListener("input", (e) => {
  const hero = document.querySelector('.hero-section');
  if (hero) {
    if (e.target.value.trim() !== "") {
      hero.style.display = 'none';
    } else {
      hero.style.display = 'block';
    }
  }
  renderFoods(e.target.value);
});

// Original Cart logic remains intact but optimized
function addToCart(productId, qtyToAdd = 1) {
  const product = products.find((p) => String(p.id) === String(productId));
  if (!product || product.stock <= 0) return;

  const storageItems = localStorage.getItem(`cart`);
  let items = storageItems ? JSON.parse(storageItems) : [];

  const existingIndex = items.findIndex((item) => String(item.id) === String(productId));

  if (existingIndex !== -1) {
    items[existingIndex].qty += qtyToAdd;
    items[existingIndex].price = product.price;
  } else {
    items.push({ ...product, qty: qtyToAdd, price: product.price });
  }

  localStorage.setItem(`cart`, JSON.stringify(items));
  updateCartCountDisplay();
  if (window.cartView) window.cartView.render();
  showAddToCartNotification(product.name);
}

function updateCartCountDisplay() {
  const cartCount = document.getElementById("cartCount");
  const floatingCartCount = document.getElementById("floatingCartCount");
  const floatingCart = document.getElementById("floatingCart");

  const storageItems = localStorage.getItem("cart");
  let count = 0;

  if (storageItems) {
    const items = JSON.parse(storageItems);
    count = items.reduce((acc, item) => acc + item.qty, 0);
  }

  // Update Header Cart
  if (cartCount) {
    cartCount.textContent = count;
    cartCount.style.display = count > 0 ? "flex" : "none";
  }

  // Update Floating Cart
  if (floatingCartCount) {
    floatingCartCount.textContent = count;
  }
  if (floatingCart) {
    // Optional: Hide floating cart if empty, or keep it as a constant shortcut
    floatingCart.style.display = count > 0 ? "flex" : "none";
  }
}
updateCartCountDisplay();

function handleNewClient() {
  showWelcomeModal();
}

// Popup and Notify helpers...
function showAddToCartNotification(productName) {
  if (window.showNotification) {
    showNotification(`${productName} added to cart`, 'success');
  }
}

let popup1 = document.getElementById("errorPopup1");
let popup2 = document.getElementById("errorPopup2");
let popup1Content = document.getElementById("popup1Content");
let popup2Content = document.getElementById("popup2Content");

function openErrorPopUp1() { if (popup1) { popup1.classList.add("show"); popup1Content.classList.add("openPopup"); } }
function openErrorPopUp2() { if (popup2) { popup2.classList.add("show"); popup2Content.classList.add("openPopup"); } }
function closeErrorPopUp1() { if (popup1) { popup1Content.classList.remove("openPopup"); setTimeout(() => popup1.classList.remove("show"), 300); } }
function closeErrorPopUp2() { if (popup2) { popup2Content.classList.remove("openPopup"); setTimeout(() => popup2.classList.remove("show"), 300); } }
