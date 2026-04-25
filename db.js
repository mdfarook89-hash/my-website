let db = null;
let SQL = null;

async function initDatabase() {
  // Load sql.js
  if (!SQL) {
    SQL = await initSqlJs({
      locateFile: file => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.2/${file}`
    });
  }

  // Try to load existing DB from localStorage
  const saved = localStorage.getItem('pos_db');
  if (saved) {
    const binary = Uint8Array.from(atob(saved), c => c.charCodeAt(0));
    db = new SQL.Database(binary);
    // Run migrations on existing DB
    migrateSchema();
  } else {
    db = new SQL.Database();
    createSchema();
    saveDb();
  }
}

function createSchema() {
  db.run(`
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT UNIQUE,
      name TEXT NOT NULL,
      price REAL NOT NULL,
      stock INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      total REAL,
      payment_method TEXT DEFAULT 'cash',
      payment_status TEXT DEFAULT 'pending',
      payment_date TEXT
    );
    CREATE TABLE IF NOT EXISTS sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER,
      product_id INTEGER,
      qty INTEGER,
      price REAL,
      FOREIGN KEY(sale_id) REFERENCES sales(id),
      FOREIGN KEY(product_id) REFERENCES products(id)
    );
    CREATE TABLE IF NOT EXISTS purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      qty INTEGER NOT NULL,
      unit_cost REAL NOT NULL,
      total_cost REAL NOT NULL,
      supplier TEXT,
      purchase_date TEXT DEFAULT CURRENT_TIMESTAMP,
      payment_status TEXT DEFAULT 'pending',
      payment_method TEXT DEFAULT 'cash',
      FOREIGN KEY(product_id) REFERENCES products(id)
    );
    CREATE TABLE IF NOT EXISTS cart (
      product_id INTEGER PRIMARY KEY,
      qty INTEGER,
      FOREIGN KEY(product_id) REFERENCES products(id)
    );
  `);
}

function migrateSchema() {
  // Add columns to sales if they don't exist
  addColumnIfNotExists('sales', 'payment_method', 'TEXT DEFAULT "cash"');
  addColumnIfNotExists('sales', 'payment_status', 'TEXT DEFAULT "pending"');
  addColumnIfNotExists('sales', 'payment_date', 'TEXT');

  // Create purchases table if not exists
  db.run(`
    CREATE TABLE IF NOT EXISTS purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      qty INTEGER NOT NULL,
      unit_cost REAL NOT NULL,
      total_cost REAL NOT NULL,
      supplier TEXT,
      purchase_date TEXT DEFAULT CURRENT_TIMESTAMP,
      payment_status TEXT DEFAULT 'pending',
      payment_method TEXT DEFAULT 'cash',
      FOREIGN KEY(product_id) REFERENCES products(id)
    );
  `);
  saveDb();
}

function addColumnIfNotExists(table, column, definition) {
  const stmt = db.prepare(`PRAGMA table_info(${table})`);
  const columns = [];
  while (stmt.step()) {
    const info = stmt.getAsObject();
    columns.push(info.name);
  }
  stmt.free();
  if (!columns.includes(column)) {
    try {
      db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      saveDb();
    } catch (e) {
      console.warn(`Failed to add column ${column}:`, e);
    }
  }
}

function saveDb() {
  const data = db.export();
  const base64 = btoa(String.fromCharCode(...data));
  localStorage.setItem('pos_db', base64);
}

// Product functions
async function getAllProducts() {
  const stmt = db.prepare('SELECT * FROM products ORDER BY name');
  const results = [];
  while (stmt.step()) {
    results.push(stmt.getAsObject());
  }
  stmt.free();
  return results;
}

async function addProduct({ sku, name, price, stock }) {
  db.run(
    'INSERT OR REPLACE INTO products (sku, name, price, stock) VALUES (?, ?, ?, ?)',
    [sku, name, price, stock]
  );
  saveDb();
}

async function updateProduct(id, { sku, name, price, stock }) {
  db.run(
    'UPDATE products SET sku=?, name=?, price=?, stock=? WHERE id=?',
    [sku, name, price, stock, id]
  );
  saveDb();
}

async function deleteProduct(id) {
  db.run('DELETE FROM products WHERE id=?', [id]);
  saveDb();
}

// Cart functions
async function addToCart(productId, qty) {
  // Check stock
  const stmt = db.prepare('SELECT stock FROM products WHERE id=?');
  stmt.bind([productId]);
  stmt.step();
  const stock = stmt.getAsObject().stock;
  stmt.free();
  if (qty > stock) {
    alert('Not enough stock');
    return false;
  }
  // Insert or update cart
  db.run(`
    INSERT INTO cart (product_id, qty)
    VALUES (?, ?)
    ON CONFLICT(product_id) DO UPDATE SET qty = qty + excluded.qty
  `, [productId, qty]);
  // Reduce stock
  db.run('UPDATE products SET stock = stock - ? WHERE id=?', [qty, productId]);
  saveDb();
  return true;
}

async function removeFromCart(productId) {
  // Get qty from cart
  const stmt = db.prepare('SELECT qty FROM cart WHERE product_id=?');
  stmt.bind([productId]);
  if (stmt.step()) {
    const qty = stmt.getAsObject().qty;
    stmt.free();
    // Restore stock
    db.run('UPDATE products SET stock = stock + ? WHERE id=?', [qty, productId]);
    // Remove from cart
    db.run('DELETE FROM cart WHERE product_id=?', [productId]);
    saveDb();
  } else {
    stmt.free();
  }
}

async function getCartItems() {
  const stmt = db.prepare(`
    SELECT cart.product_id as id, products.name, cart.qty, products.price
    FROM cart
    JOIN products ON products.id = cart.product_id
  `);
  const results = [];
  while (stmt.step()) {
    results.push(stmt.getAsObject());
  }
  stmt.free();
  return results;
}

async function checkout(paymentMethod = 'cash', paymentStatus = 'paid') {
  const cartItems = await getCartItems();
  if (cartItems.length === 0) {
    alert('Cart is empty');
    return;
  }
  // Compute total
  let total = 0;
  cartItems.forEach(item => { total += item.price * item.qty; });
  const paymentDate = paymentStatus === 'paid' ? new Date().toISOString() : null;
  // Insert sale
  db.run(
    'INSERT INTO sales (total, payment_method, payment_status, payment_date) VALUES (?, ?, ?, ?)',
    [total, paymentMethod, paymentStatus, paymentDate]
  );
  const saleId = db.exec("SELECT last_insert_rowid() as id")[0].values[0][0];
  // Insert sale items
  cartItems.forEach(item => {
    db.run('INSERT INTO sale_items (sale_id, product_id, qty, price) VALUES (?, ?, ?, ?)',
      [saleId, item.id, item.qty, item.price]);
  });
  // Clear cart
  db.run('DELETE FROM cart');
  saveDb();
  return saleId;
}

// Sales functions
async function getSales() {
  const stmt = db.prepare(`
    SELECT s.*, COUNT(si.id) as item_count
    FROM sales s
    LEFT JOIN sale_items si ON si.sale_id = s.id
    GROUP BY s.id
    ORDER BY s.created_at DESC
  `);
  const results = [];
  while (stmt.step()) {
    results.push(stmt.getAsObject());
  }
  stmt.free();
  return results;
}

async function getSaleDetails(saleId) {
  const saleStmt = db.prepare('SELECT * FROM sales WHERE id=?');
  saleStmt.bind([saleId]);
  let sale = null;
  if (saleStmt.step()) {
    sale = saleStmt.getAsObject();
  }
  saleStmt.free();
  if (!sale) return null;

  const itemsStmt = db.prepare(`
    SELECT si.*, p.name, p.sku
    FROM sale_items si
    JOIN products p ON p.id = si.product_id
    WHERE si.sale_id=?
  `);
  itemsStmt.bind([saleId]);
  const items = [];
  while (itemsStmt.step()) {
    items.push(itemsStmt.getAsObject());
  }
  itemsStmt.free();
  sale.items = items;
  return sale;
}

async function updateSalePayment(saleId, paymentMethod, paymentStatus) {
  const paymentDate = paymentStatus === 'paid' ? new Date().toISOString() : null;
  db.run(
    'UPDATE sales SET payment_method=?, payment_status=?, payment_date=? WHERE id=?',
    [paymentMethod, paymentStatus, paymentDate, saleId]
  );
  saveDb();
}

// Purchase functions
async function addPurchase({ productId, qty, unitCost, supplier = '', paymentMethod = 'cash', paymentStatus = 'paid' }) {
  const totalCost = qty * unitCost;
  const purchaseDate = new Date().toISOString();
  db.run(
    `INSERT INTO purchases (product_id, qty, unit_cost, total_cost, supplier, purchase_date, payment_status, payment_method)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [productId, qty, unitCost, totalCost, supplier, purchaseDate, paymentStatus, paymentMethod]
  );
  // Increase stock
  db.run('UPDATE products SET stock = stock + ? WHERE id=?', [qty, productId]);
  saveDb();
}

async function getPurchases() {
  const stmt = db.prepare(`
    SELECT pu.*, p.name as product_name, p.sku
    FROM purchases pu
    JOIN products p ON p.id = pu.product_id
    ORDER BY pu.purchase_date DESC
  `);
  const results = [];
  while (stmt.step()) {
    results.push(stmt.getAsObject());
  }
  stmt.free();
  return results;
}

// Filtered sales retrieval
async function getSalesFiltered({ startDate, endDate, productId } = {}) {
  const conditions = [];
  const params = [];
  if (startDate) { conditions.push('s.created_at >= ?'); params.push(startDate); }
  if (endDate) { conditions.push('s.created_at <= ?'); params.push(endDate); }
  if (productId) { conditions.push('p.id = ?'); params.push(productId); }
  const whereClause = conditions.length ? ('WHERE ' + conditions.join(' AND ')) : '';
  const stmt = db.prepare(`
    SELECT s.*, COUNT(si.id) as item_count
    FROM sales s
    LEFT JOIN sale_items si ON si.sale_id = s.id
    LEFT JOIN products p ON p.id = si.product_id
    ${whereClause}
    GROUP BY s.id
    ORDER BY s.created_at DESC
  `);
  stmt.bind(params);
  const results = [];
  while (stmt.step()) { results.push(stmt.getAsObject()); }
  stmt.free();
  return results;
}

// Filtered purchases retrieval
async function getPurchasesFiltered({ startDate, endDate, productId } = {}) {
  const conditions = [];
  const params = [];
  if (startDate) { conditions.push('pu.purchase_date >= ?'); params.push(startDate); }
  if (endDate) { conditions.push('pu.purchase_date <= ?'); params.push(endDate); }
  if (productId) { conditions.push('p.id = ?'); params.push(productId); }
  const whereClause = conditions.length ? ('WHERE ' + conditions.join(' AND ')) : '';
  const stmt = db.prepare(`
    SELECT pu.*, p.name as product_name, p.sku
    FROM purchases pu
    JOIN products p ON p.id = pu.product_id
    ${whereClause}
    ORDER BY pu.purchase_date DESC
  `);
  stmt.bind(params);
  const results = [];
  while (stmt.step()) { results.push(stmt.getAsObject()); }
  stmt.free();
  return results;
}

async function updatePurchasePayment(purchaseId, paymentMethod, paymentStatus) {
  db.run(
    'UPDATE purchases SET payment_method=?, payment_status=? WHERE id=?',
    [paymentMethod, paymentStatus, purchaseId]
  );
  saveDb();
}

// Expose functions globally for UI scripts
window.initDatabase = initDatabase;
window.getAllProducts = getAllProducts;
window.addProduct = addProduct;
window.updateProduct = updateProduct;
window.deleteProduct = deleteProduct;
window.addToCart = addToCart;
window.removeFromCart = removeFromCart;
window.getCartItems = getCartItems;
window.checkout = checkout;
window.getSales = getSales;
window.getSaleDetails = getSaleDetails;
window.updateSalePayment = updateSalePayment;
window.addPurchase = addPurchase;
window.getPurchases = getPurchases;
window.updatePurchasePayment = updatePurchasePayment;
window.getSalesFiltered = getSalesFiltered;
window.getPurchasesFiltered = getPurchasesFiltered;
