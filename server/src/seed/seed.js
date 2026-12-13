/**
 * DEVELOPMENT-ONLY demo seed.
 *
 * Creates one fake retail business with stores, users, catalog, and workflow
 * documents in every major state. It is safe to re-run: if the demo business
 * slug already exists it exits without touching data.
 *
 * Never run this against production data. All names, emails, and phone
 * numbers are fictitious, and the shared demo password must be changed if an
 * environment is ever exposed beyond a developer machine.
 */
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { connectDb, disconnectDb } from '../config/db.js';
import { env } from '../config/env.js';
import { hashPassword } from '../shared/auth/password.js';
import { Business } from '../modules/businesses/models/Business.js';
import { User } from '../modules/users/models/User.js';
import { Membership } from '../modules/users/models/Membership.js';
import { Category } from '../modules/products/models/Category.js';
import { Product } from '../modules/products/models/Product.js';
import { Supplier } from '../modules/suppliers/models/Supplier.js';
import { StockBalance } from '../modules/inventory/models/StockBalance.js';
import { createStore } from '../modules/stores/stores.service.js';
import { createProduct } from '../modules/products/product.service.js';
import { createOpeningBalances } from '../modules/inventory/inventory.service.js';
import {
  createPurchaseOrder,
  receivePurchaseOrder,
  submitPurchaseOrder
} from '../modules/purchase-orders/purchase-order.service.js';
import {
  createAdjustment,
  postAdjustment,
  submitAdjustment
} from '../modules/adjustments/adjustment.service.js';
import {
  approveTransfer,
  createTransfer,
  dispatchTransfer,
  receiveTransfer,
  requestTransfer
} from '../modules/transfers/transfer.service.js';
import {
  approveStockCount,
  createStockCount,
  postStockCount,
  saveCountedItems,
  startStockCount,
  submitStockCount
} from '../modules/stock-counts/stock-count.service.js';

const DEMO_SLUG = 'demo-retail';
const DEMO_PASSWORD = 'DemoPassw0rd!2024';
const CURRENCY = 'USD';
const APPROVAL_THRESHOLD_MINOR = 500000;

const CATEGORY_NAMES = ['Beverages', 'Pantry', 'Fresh Produce', 'Household', 'Personal Care'];

const PRODUCTS = [
  ['Coffee Beans', 'BEV-COF-001', 'kg', 1450, 2299, 3, 'Beverages'],
  ['Espresso Blend', 'BEV-ESP-002', 'kg', 1620, 2499, 3, 'Beverages'],
  ['Green Tea', 'BEV-TEA-003', 'box', 480, 899, 10, 'Beverages'],
  ['Herbal Tea', 'BEV-TEA-004', 'box', 520, 949, 10, 'Beverages'],
  ['Sparkling Water', 'BEV-WAT-005', 'litre', 190, 399, 20, 'Beverages'],
  ['Orange Juice', 'BEV-JUI-006', 'litre', 340, 599, 12, 'Beverages'],
  ['Cola', 'BEV-COL-007', 'box', 720, 1199, 8, 'Beverages'],
  ['Almond Milk', 'BEV-MLK-008', 'litre', 390, 699, 12, 'Beverages'],
  ['Basmati Rice', 'PAN-RIC-009', 'kg', 620, 1099, 5, 'Pantry'],
  ['Jasmine Rice', 'PAN-RIC-010', 'kg', 580, 1049, 5, 'Pantry'],
  ['Spaghetti', 'PAN-PAS-011', 'box', 310, 599, 10, 'Pantry'],
  ['Penne', 'PAN-PAS-012', 'box', 310, 599, 10, 'Pantry'],
  ['Olive Oil', 'PAN-OIL-013', 'litre', 1180, 1899, 4, 'Pantry'],
  ['Sunflower Oil', 'PAN-OIL-014', 'litre', 540, 949, 6, 'Pantry'],
  ['Canned Tomatoes', 'PAN-CAN-015', 'piece', 180, 349, 20, 'Pantry'],
  ['Canned Beans', 'PAN-CAN-016', 'piece', 160, 319, 20, 'Pantry'],
  ['Honey', 'PAN-HON-017', 'kg', 980, 1599, 3, 'Pantry'],
  ['Sugar', 'PAN-SUG-018', 'kg', 210, 429, 8, 'Pantry'],
  ['Flour', 'PAN-FLO-019', 'kg', 240, 469, 8, 'Pantry'],
  ['Oats', 'PAN-OAT-020', 'box', 350, 649, 8, 'Pantry'],
  ['Apples', 'PRO-APP-021', 'kg', 290, 549, 6, 'Fresh Produce'],
  ['Bananas', 'PRO-BAN-022', 'kg', 170, 349, 6, 'Fresh Produce'],
  ['Tomatoes', 'PRO-TOM-023', 'kg', 260, 499, 6, 'Fresh Produce'],
  ['Potatoes', 'PRO-POT-024', 'kg', 140, 299, 8, 'Fresh Produce'],
  ['Onions', 'PRO-ONI-025', 'kg', 150, 319, 8, 'Fresh Produce'],
  ['Carrots', 'PRO-CAR-026', 'kg', 190, 379, 8, 'Fresh Produce'],
  ['Spinach', 'PRO-SPI-027', 'box', 230, 449, 5, 'Fresh Produce'],
  ['Oranges', 'PRO-ORA-028', 'kg', 280, 529, 6, 'Fresh Produce'],
  ['Dish Soap', 'HOU-DIS-029', 'piece', 320, 599, 12, 'Household'],
  ['Laundry Detergent', 'HOU-LAU-030', 'piece', 890, 1499, 6, 'Household'],
  ['Paper Towels', 'HOU-PAP-031', 'box', 640, 1099, 8, 'Household'],
  ['Trash Bags', 'HOU-TRA-032', 'box', 450, 849, 8, 'Household'],
  ['Glass Cleaner', 'HOU-GLA-033', 'piece', 380, 699, 10, 'Household'],
  ['Sponges', 'HOU-SPO-034', 'box', 260, 499, 12, 'Household'],
  ['Shampoo', 'PER-SHA-035', 'piece', 520, 949, 10, 'Personal Care'],
  ['Conditioner', 'PER-CON-036', 'piece', 540, 999, 10, 'Personal Care'],
  ['Bar Soap', 'PER-SOA-037', 'piece', 140, 299, 20, 'Personal Care'],
  ['Toothpaste', 'PER-TOO-038', 'piece', 290, 549, 15, 'Personal Care'],
  ['Hand Sanitizer', 'PER-SAN-039', 'piece', 310, 599, 12, 'Personal Care'],
  ['Body Lotion', 'PER-LOT-040', 'piece', 680, 1199, 8, 'Personal Care']
];

function log(message) {
  console.info(`[seed] ${message}`);
}

function isDecimalUnit(unit) {
  return ['kg', 'litre', 'meter'].includes(unit);
}

function money(minorUnits) {
  return Math.round(minorUnits);
}

async function createUsersAndBusiness() {
  const passwordHash = await hashPassword(DEMO_PASSWORD);

  const owner = await User.create({
    name: 'Demo Owner',
    email: 'owner@demo.test',
    passwordHash
  });

  const business = await Business.create({
    name: 'Demo Retail Cooperative',
    slug: DEMO_SLUG,
    ownerUserId: owner._id,
    currency: CURRENCY,
    timezone: 'UTC',
    status: 'active',
    settings: {
      adjustmentApprovalThresholdMinor: APPROVAL_THRESHOLD_MINOR,
      sensitiveAdjustmentReasons: ['damage', 'loss'],
      allowPublicRegistration: false
    }
  });

  const ownerMembership = await Membership.create({
    businessId: business._id,
    userId: owner._id,
    role: 'owner',
    storeIds: [],
    status: 'active'
  });

  return { owner, business, ownerMembership, passwordHash };
}

async function createTeam(business, passwordHash, mainStore, branchStore) {
  const definitions = [
    ['Demo Admin', 'admin@demo.test', 'admin', []],
    ['Demo Manager', 'manager@demo.test', 'manager', [mainStore._id, branchStore._id]],
    ['Demo Clerk', 'clerk@demo.test', 'clerk', [mainStore._id]],
    ['Demo Viewer', 'viewer@demo.test', 'viewer', [mainStore._id, branchStore._id]]
  ];

  const users = [];
  for (const [name, email, role, storeIds] of definitions) {
    const user = await User.create({ name, email, passwordHash });
    await Membership.create({
      businessId: business._id,
      userId: user._id,
      role,
      storeIds,
      status: 'active'
    });
    users.push(user);
  }
  return users;
}

async function seedCatalog(auth) {
  const categories = [];
  for (const name of CATEGORY_NAMES) {
    categories.push(
      await Category.create({ businessId: auth.business._id, name })
    );
  }
  const categoriesByName = new Map(categories.map((category) => [category.name, category]));

  const suppliers = await Supplier.insertMany([
    {
      businessId: auth.business._id,
      name: 'Northwind Wholesale',
      contactName: 'Alex Morgan',
      phone: '555-0101',
      email: 'orders@northwind.example.test',
      address: '12 Market Lane, Springfield'
    },
    {
      businessId: auth.business._id,
      name: 'Evergreen Distributors',
      contactName: 'Priya Shah',
      phone: '555-0102',
      email: 'supply@evergreen.example.test',
      address: '88 Orchard Road, Riverton'
    },
    {
      businessId: auth.business._id,
      name: 'Harbor Foods',
      contactName: 'Daniel Cho',
      phone: '555-0103',
      email: 'hello@harborfoods.example.test',
      address: '4 Pier Street, Lakeside'
    }
  ]);

  const products = [];
  for (const [name, sku, unitOfMeasure, baseCost, sellingPrice, reorderLevel, categoryName] of PRODUCTS) {
    const product = await createProduct(auth, {
      name,
      sku,
      unitOfMeasure,
      baseCost: money(baseCost),
      sellingPrice: money(sellingPrice),
      reorderLevel,
      categoryId: categoriesByName.get(categoryName)._id
    });
    products.push(product);
  }

  return { categories, suppliers, products };
}

function openingQuantity(product, index, multiplier) {
  const base = isDecimalUnit(product.unitOfMeasure) ? 40.5 : 60;
  const raw = (base + (index % 5) * 2) * multiplier;
  return isDecimalUnit(product.unitOfMeasure)
    ? Math.round(raw * 1000) / 1000
    : Math.round(raw);
}

async function seedOpeningBalances(auth, store, products) {
  const items = products.map((product, index) => ({
    productId: product._id.toString(),
    quantity: openingQuantity(product, index, 1),
    unitCostMinor: product.baseCost
  }));

  await createOpeningBalances({
    auth,
    storeId: store._id,
    items,
    note: 'Demo opening balances',
    idempotencyKey: `seed-opening-${store.code}-${randomUUID()}`
  });

  return items;
}

async function seedOpeningForBranch(auth, store, products) {
  const items = products.map((product, index) => ({
    productId: product._id.toString(),
    quantity: openingQuantity(product, index, 0.45),
    unitCostMinor: product.baseCost
  }));

  await createOpeningBalances({
    auth,
    storeId: store._id,
    items,
    note: 'Demo branch opening balances',
    idempotencyKey: `seed-opening-${store.code}-${randomUUID()}`
  });

  return items;
}

function lineFor(product, quantity) {
  return { productId: product._id.toString(), quantity, unitCost: product.baseCost };
}

async function seedPurchaseOrders(auth, store, suppliers, products) {
  const draft = await createPurchaseOrder(auth, {
    storeId: store._id,
    supplierId: suppliers[0]._id,
    items: [lineFor(products[0], 12), lineFor(products[8], 20)],
    taxTotal: 480,
    discountTotal: 0
  });

  const submitted = await createPurchaseOrder(auth, {
    storeId: store._id,
    supplierId: suppliers[1]._id,
    items: [lineFor(products[20], 30), lineFor(products[22], 24)],
    taxTotal: 320,
    discountTotal: 100
  });
  await submitPurchaseOrder(auth, submitted.order._id);

  const partiallyReceived = await createPurchaseOrder(auth, {
    storeId: store._id,
    supplierId: suppliers[2]._id,
    items: [lineFor(products[10], 24), lineFor(products[11], 18)],
    taxTotal: 250,
    discountTotal: 0
  });
  await submitPurchaseOrder(auth, partiallyReceived.order._id);
  await receivePurchaseOrder({
    auth,
    orderId: partiallyReceived.order._id,
    receipt: {
      items: [
        { productId: products[10]._id.toString(), receivedQty: 10 },
        { productId: products[11]._id.toString(), receivedQty: 6 }
      ],
      note: 'First delivery — remainder backordered',
      idempotencyKey: `seed-po-partial-${randomUUID()}`
    }
  });

  const received = await createPurchaseOrder(auth, {
    storeId: store._id,
    supplierId: suppliers[0]._id,
    items: [lineFor(products[28], 12), lineFor(products[34], 10)],
    taxTotal: 180,
    discountTotal: 0
  });
  await submitPurchaseOrder(auth, received.order._id);
  await receivePurchaseOrder({
    auth,
    orderId: received.order._id,
    receipt: {
      items: [
        { productId: products[28]._id.toString(), receivedQty: 12 },
        { productId: products[34]._id.toString(), receivedQty: 10 }
      ],
      note: 'Complete delivery',
      idempotencyKey: `seed-po-received-${randomUUID()}`
    }
  });

  return { draft: draft.order, submitted: submitted.order };
}

async function seedAdjustments(auth, mainStore, branchStore, products) {
  const pending = await createAdjustment(auth, {
    storeId: mainStore._id,
    reasonCode: 'damage',
    items: [
      { productId: products[4]._id.toString(), quantityDelta: -2, note: 'Crushed during handling' },
      { productId: products[22]._id.toString(), quantityDelta: -1, note: 'Spoiled on shelf' }
    ]
  });
  await submitAdjustment(auth, pending.adjustment._id);

  const posted = await createAdjustment(auth, {
    storeId: branchStore._id,
    reasonCode: 'correction',
    items: [
      { productId: products[36]._id.toString(), quantityDelta: -1, unitCost: products[36].baseCost, note: 'Barcode mismatch' }
    ]
  });
  await submitAdjustment(auth, posted.adjustment._id);
  await postAdjustment(auth, posted.adjustment._id, {
    idempotencyKey: `seed-adjustment-post-${randomUUID()}`
  });

  return { pending: pending.adjustment, posted: posted.adjustment };
}

async function seedTransfers(auth, mainStore, branchStore, products) {
  const dispatched = await createTransfer(auth, {
    fromStoreId: mainStore._id,
    toStoreId: branchStore._id,
    items: [{ productId: products[1]._id.toString(), requestedQty: 3 }]
  });
  await requestTransfer(auth, dispatched._id);
  await approveTransfer(auth, dispatched._id);
  await dispatchTransfer(auth, dispatched._id, {
    idempotencyKey: `seed-transfer-dispatch-${randomUUID()}`
  });

  const partiallyReceived = await createTransfer(auth, {
    fromStoreId: mainStore._id,
    toStoreId: branchStore._id,
    items: [{ productId: products[14]._id.toString(), requestedQty: 4 }]
  });
  await requestTransfer(auth, partiallyReceived._id);
  await approveTransfer(auth, partiallyReceived._id);
  await dispatchTransfer(auth, partiallyReceived._id, {
    idempotencyKey: `seed-transfer-partial-dispatch-${randomUUID()}`
  });
  await receiveTransfer(auth, partiallyReceived._id, {
    lines: [{ productId: products[14]._id.toString(), receivedQty: 2 }],
    idempotencyKey: `seed-transfer-partial-receive-${randomUUID()}`
  });

  const received = await createTransfer(auth, {
    fromStoreId: mainStore._id,
    toStoreId: branchStore._id,
    items: [{ productId: products[30]._id.toString(), requestedQty: 2 }]
  });
  await requestTransfer(auth, received._id);
  await approveTransfer(auth, received._id);
  await dispatchTransfer(auth, received._id, {
    idempotencyKey: `seed-transfer-received-dispatch-${randomUUID()}`
  });
  await receiveTransfer(auth, received._id, {
    lines: [{ productId: products[30]._id.toString(), receivedQty: 2 }],
    idempotencyKey: `seed-transfer-received-receive-${randomUUID()}`
  });

  return { dispatched, partiallyReceived, received };
}

async function balanceFor(storeId, productId) {
  const balance = await StockBalance.findOne({ storeId, productId }).lean();
  return balance ? balance.quantityOnHand : 0;
}

async function seedStockCounts(auth, mainStore, branchStore, products) {
  const counting = await createStockCount(auth, {
    storeId: mainStore._id,
    items: products.slice(0, 5).map((product) => ({ productId: product._id.toString() }))
  });
  await startStockCount(auth, counting.count._id);
  const countLines = [];
  for (const product of products.slice(0, 5)) {
    const qty = await balanceFor(mainStore._id, product._id);
    countLines.push({ productId: product._id.toString(), countedQty: qty });
  }
  await saveCountedItems(auth, counting.count._id, countLines);

  const posted = await createStockCount(auth, {
    storeId: branchStore._id,
    items: [products[6], products[12], products[26]].map((product) => ({
      productId: product._id.toString()
    }))
  });
  await startStockCount(auth, posted.count._id);
  const postedLines = [];
  for (const product of [products[6], products[12], products[26]]) {
    const qty = await balanceFor(branchStore._id, product._id);
    postedLines.push({
      productId: product._id.toString(),
      countedQty: Math.max(0, Math.round((qty - 1) * 1000) / 1000)
    });
  }
  await saveCountedItems(auth, posted.count._id, postedLines);
  await submitStockCount(auth, posted.count._id);
  await approveStockCount(auth, posted.count._id, {
    reconciliationNote: 'Counted by demo seed; no intervening movements.'
  });
  await postStockCount(auth, posted.count._id, {
    idempotencyKey: `seed-count-post-${randomUUID()}`
  });

  return { counting: counting.count, posted: posted.count };
}

async function seed() {
  if (env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed demo data when NODE_ENV=production.');
  }

  log('connecting to database...');
  await connectDb(process.env.SEED_MONGODB_URI || env.MONGODB_URI, {
    requireReplicaSet: true,
    serverSelectionTimeoutMS: env.MONGODB_SERVER_SELECTION_TIMEOUT_MS
  });

  const existing = await Business.findOne({ slug: DEMO_SLUG }).lean();
  if (existing) {
    log(`demo business "${DEMO_SLUG}" already exists — nothing to do.`);
    return;
  }

  log('creating business and demo accounts...');
  const { owner, business, ownerMembership, passwordHash } = await createUsersAndBusiness();
  const auth = { user: owner, business, membership: ownerMembership };

  log('creating stores...');
  const mainStore = await createStore(auth, {
    name: 'Downtown Flagship',
    code: 'DT-01',
    address: '100 Main Street, Springfield',
    phone: '555-0201'
  });
  const branchStore = await createStore(auth, {
    name: 'Riverside Branch',
    code: 'RB-02',
    address: '25 River Road, Riverton',
    phone: '555-0202'
  });

  await createTeam(business, passwordHash, mainStore, branchStore);

  log('creating categories, suppliers, and 40 products...');
  const { suppliers, products } = await seedCatalog(auth);

  log('posting opening balances with opening movements...');
  await seedOpeningBalances(auth, mainStore, products);
  await seedOpeningForBranch(auth, branchStore, products);

  log('creating purchase orders in draft/submitted/partially_received/received states...');
  await seedPurchaseOrders(auth, mainStore, suppliers, products);

  log('creating adjustments (pending approval and posted)...');
  await seedAdjustments(auth, mainStore, branchStore, products);

  log('creating transfers (dispatched, partially received, received)...');
  await seedTransfers(auth, mainStore, branchStore, products);

  log('creating stock counts (counting and posted)...');
  await seedStockCounts(auth, mainStore, branchStore, products);

  const productCount = await Product.countDocuments({ businessId: business._id });
  log(
    `done: ${productCount} products, 2 stores, 5 users, 3 suppliers, and workflow documents seeded.`
  );
  log(`demo login: owner@demo.test / ${DEMO_PASSWORD} (development only — change it).`);
}

export { seed };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  seed()
    .then(async () => {
      await disconnectDb();
      process.exit(0);
    })
    .catch(async (error) => {
      console.error('[seed] failed:', error.message);
      await disconnectDb().catch(() => {});
      process.exit(1);
    });
}