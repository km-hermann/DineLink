---
name: DineLink LAN audit
overview: Offline dine-in essentials for DineLink — SQLite, staff-recorded cash, a live kitchen screen, and one guest shell on the LAN. Online payments, delivery, and a framework rewrite stay out.
todos:
  - id: sqlite-auth
    content: Replace db.json with SQLite transactions and server-checked staff auth; stop broadcasting secrets
    status: pending
  - id: order-money
    content: Server-priced idempotent orders, legal status machine, staff cash ledger, fix double qty pricing
    status: pending
  - id: realtime-scope
    content: Scoped WebSocket deltas with resync; remove full-db broadcasts and duplicate sockets
    status: pending
  - id: guest-shell
    content: Merge guest home, cart, and orders into one HTML shell so the WebSocket and audio stay alive across views
    status: pending
  - id: alerts
    content: In-tab sounds, wake lock, and Android notifications on the guest shell
    status: pending
  - id: cleanup-tests
    content: Remove dead routes, fake trends, and add tests for pay, stock, and idempotency
    status: pending
isProject: false
---

# DineLink audit and architecture

This is a working LAN prototype: multi-page HTML, Express, one JSON file, and WebSockets already push status to open screens. It is not sellable until money, stock, and admin actions are decided only on the server, and the database cannot be wiped or corrupted by a power cut.

## What this product is

DineLink is one restaurant, one kitchen PC, table tablets, and phones on the same router. Guests order at the table. They pay cash in hand. There is no delivery and no internet.

Generic “real-time ordering” advice does not fit that. The pieces below are the ones worth taking. The rest would fight the product.

**Keep, and finish**

- One local Node process (Express + the `ws` library already in [Backend/server.js](Backend/server.js)). Do not switch to Socket.io, FastAPI, or microservices. Rooms are a subscribe filter on the existing socket (`kitchen` vs `table:{id}`), not a new library.
- SQLite on that PC. PostgreSQL and Redis are for multi-server or driver GPS. This build has neither.
- Browser screens only. Kitchen display is the admin Live Orders tab. Guests use the local URL. No app store, no USSD.
- Live menu stock. **[Based on existing examples]** [Frontend/js/home.js](Frontend/js/home.js) already badges `stock` and grays out `stock <= 0`, and `product_update` patches open menus. The hole is the server still accepts the order and floors stock at 0. Sold-out must be a hard reject.
- Two-way ticket status. Kitchen taps pending to cooking to ready. Guest or staff marks served. Guest asks for the bill. Staff records cash. That is the dine-in version of a tracker. “Out for delivery” does not belong.
- QR codes that open `http://<kitchen-pc-ip>:3000/...` with a signed table token. A photo of yesterday’s code must not open a live tab. Staff can close or rotate the token when the table turns. *(The rotating-code idea matches self-hosted QR systems such as Nodedr; this repo has no QR yet, only typed table numbers.)*
- Cashier step on the kitchen PC: amount due, cash received, change, written in the same transaction as `paid`. Card and Mobile Money APIs (Stripe, Paystack, Flutterwave, MTN MoMo) need the internet and webhooks. They stay out. A staff note like “paid on the MoMo phone” can be a payment method label later. It is not an API.
- Kitchen sound from code (or a file shipped in the project), unlocked by the first tap. **[Based on existing examples]** Icons are inline SVG. The ordering pages do not load a CDN. [Frontend/recap.html](Frontend/recap.html) is the exception: it links Google Fonts and will look wrong with no internet. The live app must not gain that kind of link.
- One guest document so the socket and the beep survive moving from menu to cart to tracker.

**Already here, leave alone until the core is safe**

- **[Based on existing examples]** Categories and tags filter the menu. `cookingTime` is a number on the product card. It is not a running kitchen timer. A timer on the ticket is useful and small. Meal-period menus (breakfast/lunch) are not required for the first sale.
- Feedback stars already post to `/feedback`. They are not a must-have. Do not block the money work on them.

**Do not build in this pass**

- Pay-before-cook. For this dining room the kitchen must see the ticket before cash is in the drawer. Gating `POST /orders` on a payment webhook is the wrong lifecycle.
- Delivery drivers, maps, pickup vs delivery, address fields, loyalty, allergens, item modifiers (spice, extras). Modifiers need their own lines and prices. Add them only after unit price, stock, and cash are trustworthy.
- IndexedDB outbox for waiters who leave Wi-Fi. Tablets stay in the room. `localStorage` already holds the cart. A sync queue is a later hardening step, not the skeleton.
- Thermal printers. Optional after tickets and cash are correct.
- Customer accounts. A table tab (name + table token + session) is the user. No `users` table for guests.

Comparable offline products (FloCafe, Nodedr, Satisfecho, SambaPOS) are references for layout and for “QR must not stay valid forever.” They are not dependencies. DineLink stays this repo: Node, SQLite, vanilla JS.

```mermaid
stateDiagram-v2
  direction LR
  pending --> cooking: kitchen
  cooking --> ready: kitchen
  ready --> served: guestOrStaff
  served --> awaitingCash: guestRequestsBill
  awaitingCash --> paid: staffRecordsCash
  pending --> canceled: guestOrStaff
  cooking --> canceled: staff
  paid --> ledger: immediateAppend
```

## 1. Stack, database, and live updates

**[Based on existing examples]** [Backend/package.json](Backend/package.json) depends on `express`, `ws`, `cors`, and `json-server`. [Backend/server.js](Backend/server.js) never loads `json-server` or the `cors` package. It hand-rolls CORS (`Access-Control-Allow-Origin: *`), serves [Frontend](Frontend) as static files, and listens on `0.0.0.0:3000`. Pages are [Frontend/home.html](Frontend/home.html), [Frontend/cart.html](Frontend/cart.html), [Frontend/order.html](Frontend/order.html), [Frontend/adminDashboard.html](Frontend/adminDashboard.html). Live UI is vanilla JS: [Frontend/js/config.js](Frontend/js/config.js) `connectWebSocket` (reconnect with backoff), [Frontend/js/home.js](Frontend/js/home.js), [Frontend/js/order.js](Frontend/js/order.js), [Frontend/js/adminDashboard.js](Frontend/js/adminDashboard.js). Persistence is [Backend/db.json](Backend/db.json) (~4500 lines) via `loadDb` / `saveDb` (`readFileSync` / `writeFileSync`) inside a single promise queue `executeDbAction`.

**What already works.** Inside one page, kitchen and guest screens do not reload. `order_update`, `product_update`, `history_update`, and similar messages patch in-memory lists and re-render. Admin orders keep DOM nodes in `renderedOrders`. That pattern is the right shape. A React rewrite would not make the LAN faster.

**Multi-page cost (guest flow only).** **[Based on existing examples]** Menu, cart, and tracking are three documents: [Frontend/home.html](Frontend/home.html), [Frontend/cart.html](Frontend/cart.html), and [Frontend/order.html](Frontend/order.html). The header links are full navigations (`href="cart.html"`, `href="order.html"`). Each load throws away the JS heap and the WebSocket from [Frontend/js/config.js](Frontend/js/config.js). The next page opens a new socket, waits for `init`, and refetches `/products` or `/orders`. Cart contents survive only because they sit in `localStorage`.

On a local router the HTML, CSS, and JS are small, so this is not a bandwidth problem. The guest feels a blank frame, scroll position resets, and for a moment there is no live channel. A “ready” beep cannot play on the menu page, because only [Frontend/js/order.js](Frontend/js/order.js) is listening, and only while `order.html` is the open document. Background-tab audio rules get worse if the guest has to keep a second page alive. Admin stays on one document already ([Frontend/adminDashboard.html](Frontend/adminDashboard.html) tabs), so the kitchen does not pay this cost.

**Guest shell, not a new framework.** Put menu, cart, and order tracking in one HTML document and swap views in place (show/hide or replace the main region). Keep the existing vanilla files, loaded once. One socket stays up, the Web Audio context stays unlocked after the welcome tap, and “ready” can beep while the guest is still looking at the menu. Leave login and the admin dashboard as their own pages. *(General practice: a shared worker can hold a socket across real page loads, but iOS drops it often; one document is the reliable fix.)* Do not adopt React for this. The payload would grow, you would add a build step, and the LAN would not get faster.

**What will fail in a restaurant.**

- **[Based on existing examples]** `saveDb` rewrites the whole file with no temp-file rename and no `fsync`. `loadDb` on parse failure returns `{}`. The next queued write then saves that empty object plus one mutation and deletes products, orders, history, and admins. A power cut during `writeFileSync` is enough.
- **[Based on existing examples]** `fs.watch` on `db.json` broadcasts `dbchange` with the **entire** database 300ms after every save. Every guest WebSocket `init` also sends the full file, including `admins` (username `admin`, password `admin` at the `admins` array). History grows forever; tablets will choke.
- **[Based on existing examples]** `POST /orders` trusts client `price`, `qty`, and `status`, decrements stock with `Math.max(0, stock - qty)` even when stock is insufficient, and if an order id already exists **appends** items again. [Frontend/js/cart.js](Frontend/js/cart.js) only clears `localStorage` cart after `response.ok`. A timeout after the server saved the order makes the guest retry and creates a second ticket and a second stock hit. There is no client idempotency key.
- **[Based on existing examples]** `PUT /orders/:id` shallow-merges `req.body` onto the order. Any phone can set `status: "paid"` or replace `items`.
- **[Based on existing examples]** [Frontend/js/order.js](Frontend/js/order.js) calls `initWebSocket()` again from `onclose`, while `connectWebSocket` already schedules its own reconnect. That opens duplicate sockets.
- **[Based on existing examples]** Feedback `GET`/`POST` are registered twice in `server.js` (second pair is dead). `broadcastChange` for stock runs **inside** the DB action, before `saveDb` returns. Clients can show a stock drop that never hit disk.
- **[Based on existing examples]** [Backend/stress-test.js](Backend/stress-test.js) sends `NEW_ORDER` on the socket. The server never reads client WebSocket messages, so that test does not exercise ordering.

**Recommendation (local, one kitchen PC).** Keep Express and the `ws` server. Replace `db.json` with **SQLite** (`better-sqlite3`, WAL, `synchronous=FULL` or `NORMAL` plus explicit transactions). One Node process on the admin PC is the right size. Postgres is extra ops for no gain here. *(General practice: SQLite is the usual crash-safe store for a single-node LAN app; this repo has no SQL today.)*

Do the server work against that guest shell (admin stays a separate page):

- Commands are HTTP (or WS messages the server validates). The server prices lines from `products`, checks stock in the same transaction, and ignores client prices.
- Every place-order and collect-cash call carries an idempotency key stored in SQLite. Retries return the first result.
- WebSocket traffic is **deltas** plus a monotonic `rev`. Clients subscribe as `kitchen` or `table:{id}`. Guests do not receive other tables, history, or staff records. On gap or reconnect, one `GET /sync?since=` repairs state. Stop broadcasting the whole database.
- Write with a transaction, then publish. Atomic file replace is unnecessary once SQLite owns durability.
- Delete the unused `json-server` dependency when you touch the backend. Fix the double reconnect and the duplicate feedback routes.

Schema to introduce: `products`, `tables`, `tabs` (one open tab per table session), `orders` / `order_items` (unit price and qty separate), `payments`, `stock_moves`, `idempotency_keys`, `business_days`. Status stays on the item: `pending | cooking | ready | served | awaiting_cash | paid | canceled`.

## 2. Cash and order lifecycle

**[Based on existing examples]** Real path today:

1. Guest types a name and table in [Frontend/js/home.js](Frontend/js/home.js) or [Frontend/js/cart.js](Frontend/js/cart.js) (`localStorage`). [Frontend/recap.html](Frontend/recap.html) describes QR entry; no QR route or signed table token exists. If `order.html` has no table, [Frontend/js/order.js](Frontend/js/order.js) `getTableNumber()` stores `Math.floor(Math.random() * 100)`.
2. `POST /orders` builds id `{table}_{sessionId}` from the client session in [Frontend/js/config.js](Frontend/js/config.js).
3. Kitchen [Frontend/js/adminDashboard.js](Frontend/js/adminDashboard.js) `changeItemStatus` only advances `pending → cooking → ready`, then stops. Guest `POST /orders/confirm-delivery` sets `delivered`. `handleNotReceived` only shows a toast. It does not tell the kitchen.
4. Guest `handlePayBill` calls `POST /orders/pay` once per item and sets `paid`. Staff cannot mark paid (`delivered` returns early).
5. `startArchiver` every 10s moves `paid` or `canceled` items to `history` after 30s. Revenue on the dashboard sums `history[].price` only. Canceled stock is returned in that job, not in the cancel request. Guest cancel of `pending` deletes the line immediately and returns stock.

**Money bug.** **[Based on existing examples]** [Frontend/js/home.js](Frontend/js/home.js) `addToCart` stores `price` as unit times qty. The guest bill in `openPaymentModal` does `item.price * item.qty` again. Two grilled chickens at 2750 CFA show 11000 CFA to the guest. Admin live totals and history add `item.price` once, so the drawer and the guest bill disagree.

**Cash model to implement.** Guest devices must not set `paid`.

- QR on the table encodes a server-signed table token (HMAC with a secret that lives only on the kitchen PC). The phone opens `home.html?t=...`. Free-typed table numbers stay as a staff override, not the default. *(Signing is general practice; the repo only has typed tables.)*
- One open tab per table token. Adding food creates lines in `pending`. Same idempotency key cannot insert twice.
- Kitchen owns `pending → cooking → ready`. Guest or staff may set `ready → served`. “Not received” sets the item back to `cooking` and pushes a kitchen alert.
- “Pay bill” creates `awaiting_cash` and a total computed on the server as `unit_price * qty`. It does not mark paid.
- Staff, on the admin PC, records cash: amount due, amount received, change. That insert into `payments` and the status flip to `paid` are one transaction. The ledger row is written **then**, not 30 seconds later. Archive delay is only a UI hide.
- Voids are a new ledger row (negative), not a delete of history. `DELETE /orders/:id` as it exists now must not remain a public wipe.
- End of day: a `business_days` close sums `payments` for that day, staff enters counted cash, the difference is stored. Open `awaiting_cash` tabs are listed and cannot vanish because the browser refreshed.
- Allowed transitions live in one server function. Illegal jumps return 409.

## 3. Guest alerts and sound

**[Based on existing examples]** The only notifier is [Frontend/js/notify.js](Frontend/js/notify.js): in-page toasts. No `Audio`, `Notification`, service worker, vibration, or wake lock. Status changes call `showNotification('Order status updated!')` only while `order.html` is open and the socket is up. The 15s “Received?” timer is a `setTimeout` in the page; a background phone will stall it.

**What is realistic offline.** True phone push (Apple Push / FCM) needs the public internet. Do not promise notification-center delivery on a router with no WAN. *(General practice.)*

What will work on this LAN:

- **Tablets (kiosk):** screen stays on (`navigator.wakeLock` where Chrome allows it), order page stays open, WebSocket stays the source of truth. On the welcome tap, start a silent Web Audio context so later beeps are allowed. Play a short oscillator beep for `ready` and for cancel. Flash the document title. Use `navigator.vibrate` on Android.
- **Phones:** same in-tab sound and toast, including while the guest is on the menu view of the shell. `new Notification(...)` can show an OS banner on Android Chrome after a permission grant **while that document is still alive**. iOS Safari will not do that for a normal tab. Add to Home Screen does not create reliable offline push. The table tablet in kiosk mode is still the reliable alert device if the phone locks.
- **Kitchen PC:** a louder, distinct beep on new `pending` lines, separate from status changes. Today every `order_update` is silent on the admin page aside from a toast after the staff member’s own click.

Keep sounds generated in code (no audio files required). Unlock audio on the first tap of the welcome or kitchen screen. If the socket drops, the existing reconnect in `config.js` should re-sync and, if status moved to `ready` during the gap, beep once (compare previous status, do not beep on every `init`).

## 4. Security and commercial blockers

Priority is “must fix before any sale,” then quality.

**P0 — anyone on the Wi-Fi owns the restaurant**

- **[Based on existing examples]** No route checks a token. `POST /login` compares plaintext `admins[].password` and returns `Buffer.from(username:Date.now()).toString('base64')`. Nothing sends that token back. [Frontend/js/auth.js](Frontend/js/auth.js) only checks `sessionStorage`. Setting `isAdmin` and `adminToken` in the console opens the dashboard, and the dashboard is optional: `POST /orders`, `POST /orders/pay`, `DELETE /orders/:id`, product delete, and stock recharge work with no login.
- **[Based on existing examples]** `GET /admins` returns passwords. WebSocket `init` and `dbchange` send them to every guest.
- **[Based on existing examples]** Default credentials in `db.json` are `admin` / `admin`. The file is gitignored, but it is still served in memory to every socket.
- **[Based on existing examples]** [Frontend/js/adminAuth.js](Frontend/js/adminAuth.js) sets `isAdmin` when the URL contains `?admin=1`. The dashboard HTML loads `auth.js`, not this file, so it is unused. It is still a backdoor if a page starts including it.
- **[Based on existing examples]** Guest-supplied prices and unrestricted `PUT /orders/:id` mean a phone can zero a bill or mark it paid.
- **[Based on existing examples]** Names, tags, and item fields are interpolated into `innerHTML` (admin orders, tags, home greeting). A product or guest name containing HTML runs in the admin or guest page.

**P1 — wrong money and lost data**

- Double-multiplied guest bill (section 2).
- Non-atomic JSON and empty-object overwrite (section 1).
- Duplicate tickets on retry; oversell to stock 0.
- Revenue ignores paid items until the 30s archiver; a crash with a corrupt file drops the only copy.
- Dashboard trends are `Math.random()` in `calculateOverviewStats` (“+N%”). That is fake reporting.
- `handleNotReceived` does not alert the kitchen.
- History and feedback are world-readable (`GET /history`, `GET /orders`, `GET /feedback`), so any guest sees every table’s spend and comments.

**P2 — cleanup before you call it a product**

- Dead code: second feedback routes, unused `adminAuth.js`, unused `json-server` / `cors`, `handlePaid` in `order.js` (the live path is `handlePayBill`).
- Double WebSocket connect on the order page.
- [Backend/monitor.js](Backend/monitor.js) only logs “healthy” and never restarts the process. For a dinner service, run Node under a supervisor that restarts it, and back up the SQLite file daily to a second disk. *(General practice.)*
- CORS `*` is acceptable only while the API is not on the public internet. Bind to the LAN and require a staff session for every mutating admin route.
- No tests (`npm test` is a stub). Add a few tests for transitions, idempotent place-order, stock refusal, and “guest cannot pay.”

**Do not sell it until P0 and P1 are done.** Merge the three guest pages into one shell so live updates and sound survive navigation. Leave the admin dashboard as its own page. The commercial core is SQLite, server prices, staff-only cash capture, scoped WebSocket deltas, and a real staff login (hashed password, httpOnly cookie or signed token checked on the server, passwords never broadcast).

## Suggested build order (after you confirm)

Payment gateways, delivery, Redis, Postgres, and a frontend framework are out of this list.

1. SQLite schema, transactions, and stop-the-bleeding auth: reject unauthenticated mutations, stop sending `admins` on the socket, remove `GET /admins` passwords and `?admin=1`.
2. Server-priced `POST /orders` with idempotency, stock checks, and legal status transitions. Fix the bill to use unit price times qty from the server.
3. Split “request bill” from “staff collected cash,” write the ledger immediately, add end-of-day close.
4. Role-scoped WebSocket deltas and remove full-db `init` / `fs.watch` broadcasts.
5. One guest shell (menu, cart, tracking) with a single socket, then kiosk beeps, wake lock, and Android notifications on that document.
6. Delete dead routes and fake trend numbers; add the small server tests above.
