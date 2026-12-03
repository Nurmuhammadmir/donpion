import asyncHandler from "express-async-handler";
import Product from "../models/Product.js";
import StockEntry from "../models/StockEntry.js";
import SiteSettings from "../models/SiteSettings.js";
import Supplier from "../models/Supplier.js";
import PurchaseBatch from "../models/PurchaseBatch.js";
import Branch from "../models/Branch.js";
import Flower from "../models/Flower.js";
import { recomputeBouquetsUsingFlower } from "../utils/bouquetStock.js";
import { getUsdRateForDate } from "../utils/cbuExchangeRate.js";
import { parseRange } from "../utils/dateRange.js";

// GET /api/warehouse/exchange-rate?date=YYYY-MM-DD  (admin) — the Central
// Bank's USD rate for a purchase batch's date, auto-fetched so the admin
// never has to look it up by hand (see utils/cbuExchangeRate.js).
export const getExchangeRate = asyncHandler(async (req, res) => {
  const { date } = req.query;
  if (!date) {
    res.status(400);
    throw new Error("Укажите дату");
  }
  const result = await getUsdRateForDate(date);
  res.json(result);
});

// GET /api/warehouse/overview  (admin) — every product's current stock,
// lowest first, flagged against the admin's low-stock threshold (see
// SiteSettings.lowStockThreshold, editable on the Главная страница page).
// Also rolls up total inventory value at cost (stock × costPrice) so the
// Склад/Финансы pages can show how much money is sitting on the shelf.
export const getOverview = asyncHandler(async (req, res) => {
  const settings = await SiteSettings.findOne({ key: "homepage" });
  const threshold = settings?.lowStockThreshold ?? 5;

  // Addon-kind only — a bouquet has no stock of its own to receive or
  // correct here, its "Остаток" is only ever derived from the flowers in
  // its recipe (see utils/bouquetStock.js). Listing it here would make it
  // look like a directly-stocked item with a real Приход/Корректировка,
  // which it never is.
  const products = await Product.find({ kind: "addon" })
    .populate("category", "name")
    .select("name slug category stock isActive images costPrice")
    .sort({ stock: 1, name: 1 });

  // An oversold (negative) count is a deficit, not negative money on the shelf.
  const totalValue = products.reduce((sum, p) => sum + Math.max(0, p.stock) * (p.costPrice || 0), 0);

  res.json({
    threshold,
    totalValue,
    items: products.map((p) => ({
      _id: p._id,
      name: p.name,
      slug: p.slug,
      category: p.category,
      stock: p.stock,
      costPrice: p.costPrice || 0,
      isActive: p.isActive,
      image: p.images?.[0] || "",
      lowStock: p.stock <= threshold,
    })),
  });
});

// ---- Suppliers --------------------------------------------------------

// GET /api/warehouse/suppliers  (admin)
export const getSuppliers = asyncHandler(async (req, res) => {
  const suppliers = await Supplier.find({}).sort({ name: 1 });
  res.json(suppliers);
});

// POST /api/warehouse/suppliers  (admin)
export const createSupplier = asyncHandler(async (req, res) => {
  const supplier = await Supplier.create(req.body);
  res.status(201).json(supplier);
});

// PUT /api/warehouse/suppliers/:id  (admin)
export const updateSupplier = asyncHandler(async (req, res) => {
  const supplier = await Supplier.findById(req.params.id);
  if (!supplier) {
    res.status(404);
    throw new Error("Поставщик не найден");
  }
  Object.assign(supplier, req.body);
  await supplier.save();
  res.json(supplier);
});

// DELETE /api/warehouse/suppliers/:id  (admin)
export const deleteSupplier = asyncHandler(async (req, res) => {
  const supplier = await Supplier.findById(req.params.id);
  if (!supplier) {
    res.status(404);
    throw new Error("Поставщик не найден");
  }
  await supplier.deleteOne();
  res.json({ message: "Supplier deleted" });
});

// ---- Purchase batches ("приход партии") --------------------------------

// GET /api/warehouse/batches?branch=&limit=  (admin)
export const getBatches = asyncHandler(async (req, res) => {
  const { branch, limit = 50 } = req.query;
  const filter = {};
  if (branch) filter.branch = branch;

  const batches = await PurchaseBatch.find(filter)
    .populate("supplier", "name country")
    .populate("branch", "name")
    .populate("items.flower", "name unit")
    .sort({ date: -1 })
    .limit(Number(limit));
  res.json(batches);
});

// POST /api/warehouse/batches  (admin) — records an incoming shipment of
// one or more individual flowers from a supplier: raises Flower.stock,
// rolls each line's cost into that flower's weighted-average costPrice,
// cascades into every bouquet built from it (recomputeBouquetsUsingFlower),
// and leaves one StockEntry per line (reason "receipt") pointing back at
// this batch — same ledger-per-change discipline as createReceipt below,
// just richer. This is the real "приход" — individual flowers, never
// finished bouquets; a bouquet's own stock is only ever derived from this.
export const createBatch = asyncHandler(async (req, res) => {
  const { branchId, supplierId, invoiceNumber, date, items, notes, additionalCost, additionalCostCurrency, additionalCostExchangeRate, rateNeedsReview } =
    req.body;

  if (!branchId) {
    res.status(400);
    throw new Error("Укажите филиал");
  }
  if (!Array.isArray(items) || items.length === 0) {
    res.status(400);
    throw new Error("Добавьте хотя бы одну позицию в партию");
  }

  const branch = await Branch.findById(branchId);
  if (!branch) {
    res.status(404);
    throw new Error("Филиал не найден");
  }

  const flowers = await Flower.find({ _id: { $in: items.map((i) => i.flowerId) } });
  const flowerMap = new Map(flowers.map((f) => [String(f._id), f]));

  let totalCostUZS = 0;
  const cleanItems = [];
  for (const raw of items) {
    const flower = flowerMap.get(String(raw.flowerId));
    if (!flower) {
      res.status(400);
      throw new Error("Цветок не найден");
    }
    const quantity = Math.max(1, Math.trunc(Number(raw.quantity) || 0));
    const unitCost = Math.max(0, Number(raw.unitCost) || 0);
    const currency = raw.currency === "USD" ? "USD" : "UZS";
    const exchangeRate = currency === "USD" ? Math.max(0, Number(raw.exchangeRate) || 0) : 1;
    if (!quantity || (currency === "USD" && !exchangeRate)) {
      res.status(400);
      throw new Error("Укажите количество и курс для позиций в валюте");
    }
    const unitCostUZS = unitCost * exchangeRate;
    totalCostUZS += unitCostUZS * quantity;
    cleanItems.push({ flower, quantity, unitCost, currency, exchangeRate, unitCostUZS });
  }

  // Landed-cost overhead for the whole shipment (freight, customs, broker
  // fees) — not any single line's own price, but still real cost of
  // getting these flowers onto the shelf. Allocated below by each line's
  // share of the batch's raw goods value, not split evenly per unit —
  // a $5 carnation and a $0.40 chrysanthemum shouldn't absorb the same
  // flat overhead per stem.
  const extraCurrency = additionalCostCurrency === "USD" ? "USD" : "UZS";
  const extraRate = extraCurrency === "USD" ? Math.max(0, Number(additionalCostExchangeRate) || 0) : 1;
  const additionalCostUZS = Math.max(0, Number(additionalCost) || 0) * extraRate;
  const rawGoodsTotal = totalCostUZS; // before overhead, used only for allocation below
  totalCostUZS += additionalCostUZS;

  const batch = await PurchaseBatch.create({
    branch: branch._id,
    supplier: supplierId || null,
    invoiceNumber: invoiceNumber || "",
    date: date || Date.now(),
    items: cleanItems.map(({ flower, quantity, unitCost, currency, exchangeRate }) => ({
      flower: flower._id,
      quantity,
      unitCost,
      currency,
      exchangeRate,
    })),
    additionalCost: Math.max(0, Number(additionalCost) || 0),
    additionalCostCurrency: extraCurrency,
    additionalCostExchangeRate: extraRate,
    totalCostUZS,
    rateNeedsReview: Boolean(rateNeedsReview),
    notes: notes || "",
    createdBy: req.admin._id,
  });

  // One flower at a time (not a bulk update) since each line weighs its
  // new cost against that flower's own existing stock/cost, not a shared
  // average across the whole batch.
  for (const item of cleanItems) {
    const itemRawValue = item.quantity * item.unitCostUZS;
    const overheadShare = rawGoodsTotal > 0 ? (itemRawValue / rawGoodsTotal) * additionalCostUZS : 0;
    const landedUnitCostUZS = item.unitCostUZS + overheadShare / item.quantity;

    const existingQty = item.flower.stock;
    const existingCost = item.flower.costPrice || 0;
    const newQty = existingQty + item.quantity;
    // Only stock actually on the shelf is averaged in. An oversold
    // (negative) count was already sold at the old cost, so blending it in
    // would inflate the new cost: −15 + 20 @ 12 000 came out at 18 000/шт.
    const valuedQty = Math.max(0, existingQty);
    const newCostPrice = (valuedQty * existingCost + item.quantity * landedUnitCostUZS) / (valuedQty + item.quantity);

    item.flower.stock = newQty;
    item.flower.costPrice = newCostPrice;
    await item.flower.save();

    await StockEntry.create({
      flower: item.flower._id,
      quantity: item.quantity,
      reason: "receipt",
      note: invoiceNumber ? `Партия ${invoiceNumber}` : "Приход партии",
      branch: branch._id,
      batch: batch._id,
      unitCost: landedUnitCostUZS,
    });

    await recomputeBouquetsUsingFlower(item.flower._id);
  }

  const populated = await PurchaseBatch.findById(batch._id)
    .populate("supplier", "name country")
    .populate("branch", "name")
    .populate("items.flower", "name unit");

  res.status(201).json(populated);
});

// POST /api/warehouse/receipts  (admin) — "приход": new stock coming in.
export const createReceipt = asyncHandler(async (req, res) => {
  const { productId, quantity, note } = req.body;
  const qty = Number(quantity);
  if (!productId || !Number.isFinite(qty) || qty <= 0) {
    res.status(400);
    throw new Error("Укажите товар и положительное количество");
  }

  const existing = await Product.findById(productId).select("kind");
  if (!existing) {
    res.status(404);
    throw new Error("Товар не найден");
  }
  // A bouquet has no stock of its own — it's always derived from its
  // recipe's flowers. Receiving stock "on" one would just get silently
  // overwritten by the next recompute, so reject it outright instead of
  // pretending it did something.
  if (existing.kind === "bouquet") {
    res.status(400);
    throw new Error("У букета нет собственного остатка — приход оформляется на цветы в «Партиях»");
  }

  const product = await Product.findByIdAndUpdate(productId, { $inc: { stock: qty } }, { new: true });
  const entry = await StockEntry.create({ product: productId, quantity: qty, reason: "receipt", note: note || "" });
  res.status(201).json({ product, entry });
});

// Corrections and write-offs keep their rule of never pushing a count below
// zero (a physical recount can't be negative). But since a sale may now
// oversell into the negative, they must never *raise* an already-negative
// count either — writing off 1 from −2 used to "fix" it straight to 0.
function stockAfterCorrection(current, delta) {
  if (delta >= 0) return current + delta;
  return Math.min(current, Math.max(0, current + delta));
}

// POST /api/warehouse/adjustments  (admin) — manual correction after a
// recount, breakage, loss, etc. Quantity is signed; a note is required
// (unlike a receipt) since a correction always needs a reason on record.
// Never lets a correction push stock below zero — a physical count can't
// be negative, unlike a sale that oversold.
export const createAdjustment = asyncHandler(async (req, res) => {
  const { productId, quantity, note } = req.body;
  const qty = Number(quantity);
  if (!productId || !Number.isFinite(qty) || qty === 0) {
    res.status(400);
    throw new Error("Укажите товар и ненулевое количество");
  }
  if (!note || !String(note).trim()) {
    res.status(400);
    throw new Error("Укажите причину корректировки");
  }

  const product = await Product.findById(productId);
  if (!product) {
    res.status(404);
    throw new Error("Товар не найден");
  }
  if (product.kind === "bouquet") {
    res.status(400);
    throw new Error("У букета нет собственного остатка — корректировка делается на цветы в «Партиях»");
  }
  product.stock = stockAfterCorrection(product.stock, qty);
  await product.save();

  const entry = await StockEntry.create({ product: productId, quantity: qty, reason: "adjustment", note: note.trim() });
  res.status(201).json({ product, entry });
});

const WRITEOFF_REASON_LABELS = {
  defect_on_receipt: "Брак при приёмке",
  wilted: "Увяли",
  broken: "Сломались",
  other: "Другое",
};

// POST /api/warehouse/writeoffs  (admin) — "Списать" (ТЗ 2.1): either a
// flower or a directly-stocked addon, a quantity to remove, one of a few
// named reasons, and an optional photo (already-uploaded URL from
// POST /api/uploads). Never pushes stock below zero.
export const createWriteoff = asyncHandler(async (req, res) => {
  const { flowerId, productId, quantity, reason, note, photo } = req.body;
  const qty = Math.max(0, Math.trunc(Number(quantity) || 0));
  if (!qty) {
    res.status(400);
    throw new Error("Укажите количество для списания");
  }
  if (!WRITEOFF_REASON_LABELS[reason]) {
    res.status(400);
    throw new Error("Укажите причину списания");
  }

  const entryBase = {
    quantity: -qty,
    reason: "writeoff",
    writeoffReason: reason,
    note: note ? note.trim() : "",
    photo: photo || "",
  };

  if (flowerId) {
    const flower = await Flower.findById(flowerId);
    if (!flower) {
      res.status(404);
      throw new Error("Цветок не найден");
    }
    flower.stock = stockAfterCorrection(flower.stock, -qty);
    await flower.save();
    const entry = await StockEntry.create({ ...entryBase, flower: flower._id, unitCost: flower.costPrice });
    await recomputeBouquetsUsingFlower(flower._id);
    return res.status(201).json({ flower, entry });
  }

  if (productId) {
    const product = await Product.findById(productId);
    if (!product) {
      res.status(404);
      throw new Error("Товар не найден");
    }
    if (product.kind === "bouquet") {
      res.status(400);
      throw new Error("У букета нет собственного остатка — списание делается на цветы в «Партиях»");
    }
    product.stock = stockAfterCorrection(product.stock, -qty);
    await product.save();
    const entry = await StockEntry.create({ ...entryBase, product: product._id, unitCost: product.costPrice });
    return res.status(201).json({ product, entry });
  }

  res.status(400);
  throw new Error("Укажите цветок или товар");
});

// GET /api/warehouse/writeoffs/report?from=&to=  (admin) — Отчет по
// списаниям за период в сумах (ТЗ 2.1), total and by reason.
export const getWriteoffReport = asyncHandler(async (req, res) => {
  const { from, to } = parseRange(req.query);
  const entries = await StockEntry.find({ reason: "writeoff", createdAt: { $gte: from, $lte: to } })
    .populate("product", "name")
    .populate("flower", "name")
    .sort({ createdAt: -1 });

  const byReason = {};
  let total = 0;
  for (const entry of entries) {
    const amount = Math.abs(entry.quantity) * (entry.unitCost || 0);
    total += amount;
    byReason[entry.writeoffReason] = (byReason[entry.writeoffReason] || 0) + amount;
  }

  res.json({ range: { from, to }, total, byReason, entries });
});

// GET /api/warehouse/entries  (admin) — movement history, newest first;
// optionally scoped to one product via ?product=<id>.
export const getEntries = asyncHandler(async (req, res) => {
  const { product, flower, limit = 50 } = req.query;
  const filter = {};
  if (product) filter.product = product;
  if (flower) filter.flower = flower;

  const entries = await StockEntry.find(filter)
    .populate("product", "name slug")
    .populate("flower", "name unit")
    .sort({ createdAt: -1 })
    .limit(Number(limit));
  res.json(entries);
});

// DELETE /api/warehouse/entries  (admin) — wipes the movement log only.
// Purely a journal of how stock got where it is; current Flower.stock and
// Product.stock aren't touched, so this never changes what's actually in
// the warehouse, just the history of how it got there.
export const clearEntries = asyncHandler(async (req, res) => {
  const { deletedCount } = await StockEntry.deleteMany({});
  res.json({ deletedCount });
});
