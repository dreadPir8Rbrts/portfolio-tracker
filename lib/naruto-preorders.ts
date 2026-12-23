export const partners = ["dread", "1of1"] as const;
export type Partner = (typeof partners)[number];
export const names = { dread: "Dread", "1of1": "1of1" };
export const kinds = {
  payment: "Customer payment",
  refund: "Customer refund",
  supplier: "Supplier payment",
  shipping: "Shipping",
  processing: "Processing fee",
  other: "Other expense",
  distribution: "Distribution",
  reimbursement: "Reimbursement",
};
export type Kind = keyof typeof kinds;
export type Movement = {
  id: string;
  kind: Kind;
  amount: number;
  paid_on: string;
  partner: Partner;
  notes: string;
  order_id?: string | null;
  created_at: string;
};
export type Order = {
  id: string;
  name: string;
  email: string;
  street: string;
  city: string;
  state: string;
  zipcode: string;
  quantity: number;
  price: number;
  cost: number;
  status: "pending" | "shipped" | "delivered" | "cancelled";
  shipped: string | null;
  tracking: string;
  notes: string;
};
export type Book = {
  settings: { price: number; cost: number; target: number; revision: number };
  orders: Order[];
  payments: Movement[];
  expenses: Movement[];
  settlements: Movement[];
};
export const other = (p: Partner): Partner =>
  p === "dread" ? "1of1" : "dread";
const sum = (rows: Movement[]) => rows.reduce((n, r) => n + r.amount, 0);
export function summarize(book: Book) {
  const { payments, expenses, settlements } = book;
  const rows = book.orders.map((o) => {
    const receipts = payments.filter((p) => p.order_id === o.id);
    const paid = sum(receipts.filter((p) => p.kind === "payment"));
    const refunds = sum(receipts.filter((p) => p.kind === "refund"));
    const cancelled = o.status === "cancelled";
    const total = cancelled ? 0 : o.quantity * o.price;
    const cost = cancelled ? 0 : o.quantity * o.cost;
    // Refunds are concessions. They reduce revenue, not the original unpaid portion.
    const due = cancelled ? 0 : total - paid;
    const received = paid - refunds;
    const fees = sum(
      expenses.filter((p) => p.order_id === o.id && p.kind !== "supplier"),
    );
    const profit = total - refunds - cost - fees;
    const paymentStatus =
      paid && refunds === paid
        ? "Refunded"
        : refunds
          ? "Partially refunded"
          : cancelled
            ? "Cancelled"
            : !paid
              ? "Unpaid"
              : due
                ? "Partial"
                : "Paid in full";
    return {
      ...o,
      receipts,
      paid,
      refunds,
      received,
      due,
      costTotal: cost,
      total,
      profit,
      paymentStatus,
    };
  });
  const active = rows.filter((o) => o.status !== "cancelled");
  const cases = active.reduce((n, r) => n + r.quantity, 0);
  const revenue = rows.reduce((n, r) => n + r.total - r.refunds, 0);
  const cost = rows.reduce((n, r) => n + r.costTotal, 0);
  const due = rows.reduce((n, r) => n + r.due, 0);
  const supplier = sum(expenses.filter((e) => e.kind === "supplier"));
  const fees = sum(expenses) - supplier;
  const expected = revenue - cost - fees;
  const realized =
    rows.reduce(
      (n, o) =>
        n +
        (o.status === "delivered" || o.status === "cancelled" ? o.profit : 0),
      0,
    ) - sum(expenses.filter((e) => !e.order_id && e.kind !== "supplier"));
  const remaining = Math.max(0, cost - supplier);
  const shares = (amount: number) => {
    const first = Math.sign(amount) * Math.ceil(Math.abs(amount) / 2);
    return { dread: first, "1of1": amount - first };
  };
  const accounts = partners.map((partner) => {
    const mine = (m: Movement) => m.partner === partner;
    const collected = sum(
      payments.filter((m) => mine(m) && m.kind === "payment"),
    );
    const refunded = sum(
      payments.filter((m) => mine(m) && m.kind === "refund"),
    );
    const funded = sum(
      expenses.filter((m) => mine(m) && m.kind === "supplier"),
    );
    const spent = sum(expenses.filter((m) => mine(m) && m.kind !== "supplier"));
    const sent = sum(settlements.filter(mine));
    const incoming = sum(settlements) - sent;
    const cash = collected - refunded - funded - spent - sent + incoming;
    return {
      partner,
      collected,
      refunded,
      funded,
      spent,
      sent,
      incoming,
      cash,
      expected: shares(expected)[partner],
      realized: shares(realized)[partner],
    };
  });
  const ready =
    due === 0 &&
    supplier === cost &&
    active.every((o) => o.status === "delivered");
  const balance = ready ? accounts[0].cash - accounts[0].realized : null;
  return {
    rows,
    cases,
    revenue,
    due,
    collected: revenue - due,
    cost,
    supplier,
    remaining,
    fees,
    expected,
    realized,
    accounts,
    balance,
    activity: [...payments, ...expenses, ...settlements].sort(
      (a, b) =>
        b.paid_on.localeCompare(a.paid_on) ||
        b.created_at.localeCompare(a.created_at),
    ),
  };
}

export function csv(rows: (string | number)[][]) {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const text =
            typeof cell === "string" && /^\s*[=+@-]/.test(cell)
              ? "'" + cell
              : String(cell);
          return '"' + text.replaceAll('"', '""') + '"';
        })
        .join(","),
    )
    .join("\r\n");
}
