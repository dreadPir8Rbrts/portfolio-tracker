export type DbzItem = {
  id: string;
  order_id: string;
  name: string;
  quantity: number;
  cad_unit: number | null;
  suggested_usd: number | null;
  original_usd: number;
  disposition?: "resale" | "personal";
};
export type DbzSale = {
  id: string;
  order_id: string;
  sold_on: string;
  buyer: string;
  platform: string;
  notes: string;
  total: number;
  cancelled: boolean;
  shipped_on?: string | null;
  superseded_by?: string | null;
};
export type DbzData = {
  identity: { person: string; admin: boolean };
  orders: {
    id: string;
    name: string;
    acquired: string;
    received_on?: string | null;
    supplier_currency: "CAD" | "USD";
    cad_total: number | null;
    usd_total: number | null;
    rounding_usd: number;
  }[];
  items: DbzItem[];
  sales: DbzSale[];
  lines: {
    sale_id: string;
    item_id: string;
    quantity: number;
    unit_usd: number | null;
    line_total?: number;
  }[];
  receipts: {
    sale_id: string;
    received_on: string;
    collector: string;
    reversed_on?: string | null;
    amount: number;
    notes: string;
  }[];
  payments: {
    order_id: string;
    paid_on: string;
    payer: string;
    cad: number | null;
    usd: number;
    notes: string;
  }[];
  expenses: {
    order_id: string;
    paid_on: string;
    payer: string;
    amount: number;
    notes: string;
  }[];
  customer_credits?: {
    id: string;
    order_id: string;
    buyer: string;
    holder: string;
    amount: number;
    received_on: string;
    replacement_sale_id: string;
    applied_receipt_id?: string | null;
    refunded_on?: string | null;
    notes: string;
  }[];
  actions: {
    id: string;
    created_by: string;
    recorded_by: string;
    created_at: string;
    kind: string;
  }[];
  costs: { id: string; cost_cents: number }[];
};
export function dbzSummary(data: DbzData, orderId: string) {
  const order = data.orders.find((o) => o.id === orderId)!;
  const sales = data.sales.filter(
      (s) => s.order_id === orderId && !s.cancelled,
    ),
    saleIds = new Set(sales.map((s) => s.id));
  const lines = data.lines.filter((l) => saleIds.has(l.sale_id));
  const payments = data.payments.filter((p) => p.order_id === orderId);
  const currency = order.supplier_currency ?? "CAD";
  const supplierTotal = currency === "USD" ? order.usd_total : order.cad_total;
  if (supplierTotal == null) throw new Error("Missing supplier invoice total");
  const supplierPaid = payments.reduce(
      (n, p) => n + (currency === "USD" ? p.usd : (p.cad ?? 0)),
      0,
    ),
    supplierOwed = supplierTotal - supplierPaid,
    usdPaid = payments.reduce((n, p) => n + p.usd, 0);
  const items = data.items
    .filter((i) => i.order_id === orderId)
    .map((i) => {
      const sold = lines
        .filter((l) => l.item_id === i.id)
        .reduce((n, l) => n + l.quantity, 0);
      const shipped = lines
        .filter(
          (l) =>
            l.item_id === i.id &&
            sales.some((s) => s.id === l.sale_id && s.shipped_on),
        )
        .reduce((n, l) => n + l.quantity, 0);
      const cost = data.costs.find((c) => c.id === i.id)?.cost_cents ?? 0;
      return {
        ...i,
        quotedUnit: currency === "USD" ? i.original_usd : i.cad_unit!,
        sold,
        shipped,
        awaitingShipment: sold - shipped,
        physicalStock: i.quantity - shipped,
        remaining: i.quantity - sold,
        available: i.disposition === "personal" ? 0 : i.quantity - sold,
        kept: i.disposition === "personal" ? i.quantity - sold : 0,
        cost,
        soldCost: Math.round((cost * sold) / i.quantity),
      };
    });
  const revenue = sales.reduce((n, s) => n + s.total, 0),
    received = data.receipts
      .filter((r) => saleIds.has(r.sale_id) && !r.reversed_on)
      .reduce((n, r) => n + r.amount, 0),
    expenses = data.expenses
      .filter((e) => e.order_id === orderId)
      .reduce((n, e) => n + e.amount, 0);
  const soldCost = items.reduce((n, i) => n + i.soldCost, 0);
  return {
    order,
    items,
    sales,
    currency,
    supplierTotal,
    supplierPaid,
    supplierOwed,
    usdPaid,
    provisional: currency === "CAD" && supplierOwed > 0,
    revenue,
    customerCredit: (data.customer_credits ?? [])
      .filter(
        (c) =>
          c.order_id === orderId && !c.applied_receipt_id && !c.refunded_on,
      )
      .reduce((n, c) => n + c.amount, 0),
    received,
    owed: revenue - received,
    expenses,
    profit: revenue - soldCost - expenses,
    remainingCost: items.reduce((n, i) => n + i.cost - i.soldCost, 0),
    basis: items.reduce((n, i) => n + i.cost, 0),
  };
}
