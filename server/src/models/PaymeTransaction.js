import mongoose from "mongoose";

// A receipt the tax office registered, as Payme reports it through
// SetFiscalData (qrCodeUrl is the receipt's public check link).
const fiscalReceiptSchema = new mongoose.Schema(
  {
    receiptId: String,
    statusCode: Number,
    message: String,
    terminalId: String,
    fiscalSign: String,
    qrCodeUrl: String,
    date: String,
  },
  { _id: false }
);

// One document per Payme transaction. An order can collect several over its
// life (a declined card gets cancelled, the customer retries with another
// one), and every Merchant API call after CreateTransaction names the
// transaction by Payme's own id — so this can't be one set of fields on
// Order. Order.paymentStatus/paidAt stay the shared "is this order paid"
// record, same as with Click.
const paymeTransactionSchema = new mongoose.Schema(
  {
    paymeId: { type: String, required: true, unique: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true },
    orderNumber: { type: String, required: true },
    amount: { type: Number, required: true }, // tiyin, as Payme sent it
    paymeTime: { type: Number, required: true }, // params.time — Payme's clock, what GetStatement filters on
    state: { type: Number, enum: [1, 2, -1, -2], default: 1 },
    createTime: { type: Number, required: true },
    performTime: { type: Number, default: 0 },
    cancelTime: { type: Number, default: 0 },
    reason: { type: Number, default: null },
    // A refund gets its own fiscal receipt, separate from the payment's.
    performReceipt: { type: fiscalReceiptSchema, default: undefined },
    cancelReceipt: { type: fiscalReceiptSchema, default: undefined },
  },
  { timestamps: true }
);

// At most one open (state 1) transaction per order — the protocol's "this
// account is already awaiting payment" rule, held by the database so two
// racing CreateTransaction calls can't both get through.
paymeTransactionSchema.index({ order: 1 }, { unique: true, partialFilterExpression: { state: 1 } });
paymeTransactionSchema.index({ paymeTime: 1 });

export default mongoose.models.PaymeTransaction || mongoose.model("PaymeTransaction", paymeTransactionSchema);
