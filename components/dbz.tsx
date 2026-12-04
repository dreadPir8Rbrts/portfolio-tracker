"use client";
import { useEffect, useRef, useState } from "react";
import { DbzData, dbzSummary } from "@/lib/dbz";
import { money, parseMoney } from "@/lib/model";
const cad = (n: number) => "CA" + money(n);
const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Puerto_Rico",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
export default function DbzPanel() {
  const [data, setData] = useState<DbzData | null>(null),
    [error, setError] = useState(""),
    [success, setSuccess] = useState(""),
    [busy, setBusy] = useState(false),
    [orderId, setOrderId] = useState(""),
    [mode, setMode] = useState(""),
    [target, setTarget] = useState(""),
    [search, setSearch] = useState("");
  const [lines, setLines] = useState([
    { item_id: "", quantity: "1", price: "", lineTotal: "" },
  ]);
  const pending = useRef<{ id: string; body: string } | null>(null);
  async function load() {
    const res = await fetch("/api/dbz", { cache: "no-store" }),
      body = await res.json();
    if (!res.ok) throw new Error(body.error);
    setData(body);
    setOrderId((current) => current || body.orders[0]?.id || "");
  }
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, []);
  if (!data)
    return (
      <section className="dbz">
        <h1>DBZ Pack Sales</h1>
        <p role="status">{error || "Loading order…"}</p>
        {error && (
          <button onClick={() => load().catch((e) => setError(e.message))}>
            Retry
          </button>
        )}
      </section>
    );
  if (!orderId || !data.orders.length)
    return (
      <section className="dbz">
        <h1>DBZ Pack Sales</h1>
        <p>No DBZ orders are available for this account.</p>
      </section>
    );
  const summary = dbzSummary(data, orderId),
    admin = data.identity.admin,
    canSell = admin || ["dread", "1of1"].includes(data.identity.person);
  const sellable = summary.items.filter((i) => i.available > 0);
  const names = new Map(data.items.map((i) => [i.id, i.name]));
  function open(kind: string, id = "") {
    setMode(kind);
    setTarget(id);
    setError("");
    setSuccess("");
    pending.current = null;
    setLines([
      {
        item_id: sellable[0]?.id ?? "",
        quantity: "1",
        lineTotal: "",
        price: ((sellable[0]?.suggested_usd ?? 0) / 100).toFixed(2),
      },
    ]);
  }
  async function submit(form: HTMLFormElement) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const f = new FormData(form);
      const body: Record<string, unknown> = {
        order_id: orderId,
        kind: mode,
        date: f.get("date") || today(),
        notes: String(f.get("notes") || ""),
      };
      if (["supplier", "receipt", "expense"].includes(mode)) {
        body.person = f.get("person");
        body.usd = parseMoney(f.get("usd"));
      }
      if (mode === "supplier") body.cad = parseMoney(f.get("cad"));
      if (mode === "sale") {
        body.buyer = f.get("buyer");
        body.platform = f.get("platform");
        body.lines = lines.map((l) => ({
          item_id: l.item_id,
          quantity: Number(l.quantity),
          ...(l.lineTotal !== ""
            ? { line_total: parseMoney(l.lineTotal) }
            : { unit_usd: parseMoney(l.price) }),
        }));
      }
      if (mode === "receipt" || mode === "cancel" || mode === "ship")
        body.sale_id = target;
      if (mode === "price") {
        body.item_id = target;
        body.usd = parseMoney(f.get("usd"));
      }
      const serialized = JSON.stringify(body);
      if (!pending.current || pending.current.body !== serialized)
        pending.current = { id: crypto.randomUUID(), body: serialized };
      const res = await fetch("/api/dbz", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, id: pending.current.id }),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error);
      await load();
      pending.current = null;
      setMode("");
      setSuccess(
        "Saved. Inventory, receipts and partner balances are updated.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save");
    } finally {
      setBusy(false);
    }
  }
  const sale = summary.sales.find((s) => s.id === target);
  const due = sale
    ? sale.total -
      data.receipts
        .filter((r) => r.sale_id === sale.id)
        .reduce((n, r) => n + r.amount, 0)
    : 0;
  return (
    <section className="dbz">
      <header className="dbz-heading">
        <div>
          <p className="eyebrow">Dread + 1of1 · 50/50</p>
          <h1>DBZ Pack Sales</h1>
          <p>Original order, pack inventory, buyers and payments.</p>
        </div>
        <div className="dbz-actions">
          {canSell && (
            <button
              className="primary"
              disabled={sellable.length === 0}
              onClick={() => open("sale")}
            >
              Record sale
            </button>
          )}
          {admin && (
            <>
              <button onClick={() => open("supplier")}>Supplier payment</button>
              <button onClick={() => open("expense")}>Shipping / fee</button>
            </>
          )}
        </div>
      </header>
      {data.orders.length > 1 && (
        <label>
          Order
          <select value={orderId} onChange={(e) => setOrderId(e.target.value)}>
            {data.orders.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name} · {o.acquired}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && (
        <p className="dbz-message" role="alert">
          {error}
        </p>
      )}
      {success && (
        <p className="dbz-message" role="status">
          {success}
        </p>
      )}
      <div className="dbz-stats">
        {[
          [
            "Packs received",
            summary.items.reduce((n, i) => n + i.quantity, 0).toLocaleString(),
          ],
          [
            "Packs sold",
            summary.items.reduce((n, i) => n + i.sold, 0).toLocaleString(),
          ],
          [
            "Available to sell",
            summary.items.reduce((n, i) => n + i.available, 0).toLocaleString(),
          ],
          [
            "Kept for personal use",
            summary.items.reduce((n, i) => n + i.kept, 0).toLocaleString(),
          ],
          [
            "Awaiting shipment",
            summary.items
              .reduce((n, i) => n + i.awaitingShipment, 0)
              .toLocaleString(),
          ],
          [
            "Physical stock",
            summary.items
              .reduce((n, i) => n + i.physicalStock, 0)
              .toLocaleString(),
          ],
          ["Sales USD", money(summary.revenue)],
          ["Sale payments USD", money(summary.received)],
          ["Customer credit held", money(summary.customerCredit)],
          ["Still owed USD", money(summary.owed)],
        ].map(([label, value]) => (
          <article key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
          </article>
        ))}
      </div>
      <div className="dbz-box">
        <h2>
          {summary.provisional
            ? "Provisional USD costs and profit"
            : "Final USD purchase cost"}
        </h2>
        <p>
          {summary.provisional
            ? "USD purchase cost is estimated using the blended exchange rate of actual supplier payments. It will update when the remaining CAD balance is paid."
            : "Purchase cost uses the actual USD total paid to the supplier."}{" "}
          Historical sale prices and receipts are preserved.
        </p>
        <div className="dbz-stats">
          {[
            ["Purchase cost", money(summary.basis)],
            ["Remaining inventory cost", money(summary.remainingCost)],
            ["Recorded shipping / fees", money(summary.expenses)],
            [
              "Sales less sold-pack cost and recorded expenses",
              money(summary.profit),
            ],
          ].map(([label, value]) => (
            <article key={label}>
              <span>{label}</span>
              <strong>{value}</strong>
            </article>
          ))}
        </div>
        <p>
          Each partner owns 50%. Profit here includes all recorded DBZ expenses;
          dashboard profit allocates deal expenses to sold inventory.
        </p>
      </div>
      <div className="dbz-box">
        <h2>Initial order & supplier payments</h2>
        <p>
          Stock received: {summary.order.received_on || summary.order.acquired}{" "}
          · Total {cad(summary.order.cad_total)} · Paid {cad(summary.cadPaid)} (
          {money(summary.usdPaid)} USD) ·{" "}
          <strong>Supplier still owed {cad(summary.cadOwed)}</strong>
        </p>
        <div className="dbz-scroll">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Paid by</th>
                <th>CAD paid</th>
                <th>Actual USD paid</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {data.payments
                .filter((p) => p.order_id === orderId)
                .sort((a, b) => a.paid_on.localeCompare(b.paid_on))
                .map((p, i) => (
                  <tr key={i}>
                    <td>{p.paid_on}</td>
                    <td>{p.payer}</td>
                    <td>{cad(p.cad)}</td>
                    <td>{money(p.usd)}</td>
                    <td>{p.notes}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="dbz-box">
        <h2>Inventory by set</h2>
        <p>
          Suggested prices are USD per pack. CAD unit costs preserve the
          supplier invoice.
        </p>
        <label>
          Find a set
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search sets"
          />
        </label>
        <div className="dbz-scroll">
          <table>
            <thead>
              <tr>
                <th>Set</th>
                <th>CAD / pack</th>
                <th>Received</th>
                <th>Sold</th>
                <th>Remaining owned</th>
                <th>Available to sell</th>
                <th>Purpose</th>
                <th>
                  USD cost / pack{summary.provisional ? " (provisional)" : ""}
                </th>
                <th>Sell at USD</th>
                {admin && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {summary.items
                .filter((i) =>
                  i.name.toLowerCase().includes(search.toLowerCase()),
                )
                .map((i) => (
                  <tr key={i.id}>
                    <td>{i.name}</td>
                    <td>{cad(i.cad_unit)}</td>
                    <td>{i.quantity}</td>
                    <td>{i.sold}</td>
                    <td>
                      <strong>{i.remaining}</strong>
                    </td>
                    <td>{i.available}</td>
                    <td>
                      {i.disposition === "personal"
                        ? "Kept for personal use"
                        : "For resale"}
                    </td>
                    <td>{money(Math.round(i.cost / i.quantity))}</td>
                    <td>{money(i.suggested_usd)}</td>
                    {admin && (
                      <td>
                        <button onClick={() => open("price", i.id)}>
                          Edit price
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="dbz-box">
        {(data.customer_credits ?? []).some((c) => c.order_id === orderId) && (
          <div className="dbz-box">
            <h2>Customer credit history</h2>
            <p>
              Unused money held for customers is excluded from sales revenue, profit and
              partner proceeds. Apply or refund credits through an
              admin-reviewed correction.
            </p>
            {(data.customer_credits ?? [])
              .filter((c) => c.order_id === orderId)
              .map((c) => (
                <p key={c.id}>
                  <strong>
                    {c.buyer}: {money(c.amount)}
                  </strong>{" "}
                  · {c.applied_receipt_id ? "Applied to a sale from funds held by" : "Held by"} {c.holder} · Original payment {c.received_on}
                </p>
              ))}
          </div>
        )}
        <h2>Sales & buyers</h2>
        <p>
          Record a sale first, then add each payment when received. Stock is
          reserved on the sale date. Physical stock decreases when shipment is
          recorded.
        </p>
        {!data.sales.some((s) => s.order_id === orderId) && (
          <p>No sales recorded yet.</p>
        )}
        {data.sales
          .filter((s) => s.order_id === orderId)
          .sort((a, b) => b.sold_on.localeCompare(a.sold_on))
          .map((s) => {
            const receipts = data.receipts.filter((r) => r.sale_id === s.id),
              received = receipts.reduce((n, r) => n + r.amount, 0);
            return (
              <article className="dbz-sale" key={s.id}>
                <h3>
                  {s.buyer} · {s.sold_on}
                  {s.superseded_by
                    ? " · Superseded order (history)"
                    : s.cancelled
                      ? " · Cancelled"
                      : ""}
                </h3>
                <p>
                  {s.platform}
                  {s.notes ? " · " + s.notes : ""}
                </p>
                <ul>
                  {data.lines
                    .filter((l) => l.sale_id === s.id)
                    .map((l) => (
                      <li key={l.item_id}>
                        {l.quantity} × {names.get(l.item_id)}
                        {l.unit_usd !== null
                          ? ` at ${money(l.unit_usd)}`
                          : " (agreed line total)"}{" "}
                        ={" "}
                        {money(l.line_total ?? l.quantity * (l.unit_usd ?? 0))}
                      </li>
                    ))}
                </ul>
                <p>
                  {s.cancelled
                    ? "Cancelled"
                    : s.shipped_on
                      ? `Shipped ${s.shipped_on}`
                      : "Awaiting shipment"}
                  {s.sold_on <
                  (summary.order.received_on || summary.order.acquired)
                    ? " · Preorder"
                    : ""}
                </p>
                {admin && !s.cancelled && !s.shipped_on && (
                  <button onClick={() => open("ship", s.id)}>
                    Record shipment
                  </button>
                )}
                {s.superseded_by && (
                  <p>
                    Historical record: its original payment was reallocated to
                    the revised order and customer credit. This is not an
                    additional receipt.
                  </p>
                )}
                <p>
                  Total <strong>{money(s.total)}</strong> · Received{" "}
                  {money(received)} · Still owed{" "}
                  {s.cancelled ? "—" : money(s.total - received)}
                </p>
                {receipts.map((r, i) => (
                  <p key={i}>
                    {r.received_on}: {r.collector} received {money(r.amount)}
                    {r.notes ? " · " + r.notes : ""}
                  </p>
                ))}
                <p className="footnote">
                  Recorded by{" "}
                  {data.actions.find((a) => a.id === s.id)?.recorded_by ||
                    "Unknown"}
                </p>
                {!s.cancelled && canSell && received < s.total && (
                  <button onClick={() => open("receipt", s.id)}>
                    Record receipt
                  </button>
                )}
                {admin && !s.cancelled && !s.shipped_on && received === 0 && (
                  <button onClick={() => open("cancel", s.id)}>
                    Cancel unpaid sale
                  </button>
                )}
              </article>
            );
          })}
        <p className="footnote">
          Paid-sale refunds and partial returns require an admin-reviewed
          correction so stock, cash and partner balances stay reconciled.
        </p>
      </div>
      {data.expenses.some((e) => e.order_id === orderId) && (
        <div className="dbz-box">
          <h2>Shipping & fees</h2>
          {data.expenses
            .filter((e) => e.order_id === orderId)
            .map((e, i) => (
              <p key={i}>
                {e.paid_on} · {e.payer} · {money(e.amount)} · {e.notes}
              </p>
            ))}
        </div>
      )}
      {mode && (
        <div className="dbz-overlay">
          <section
            className="dbz-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="DBZ transaction"
          >
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submit(e.currentTarget);
              }}
            >
              <h2>
                {
                  (
                    {
                      sale: "Record sale",
                      receipt: "Record payment received",
                      supplier: "Record supplier payment",
                      expense: "Record paid shipping or fee",
                      cancel: "Cancel unpaid sale",
                      price: "Edit suggested selling price",
                      ship: "Record shipment",
                    } as Record<string, string>
                  )[mode]
                }
              </h2>
              {mode !== "price" && (
                <label>
                  Date
                  <input
                    name="date"
                    type="date"
                    required
                    defaultValue={today()}
                    min={
                      mode === "sale"
                        ? undefined
                        : mode === "ship"
                          ? [
                              sale?.sold_on || "",
                              summary.order.received_on ||
                                summary.order.acquired,
                            ]
                              .sort()
                              .at(-1)
                          : sale?.sold_on || summary.order.acquired
                    }
                  />
                </label>
              )}
              {mode === "sale" && (
                <>
                  <label>
                    Buyer
                    <input name="buyer" required maxLength={200} />
                  </label>
                  <label>
                    Platform
                    <input
                      name="platform"
                      placeholder="eBay, PayPal, direct…"
                    />
                  </label>
                  {lines.map((l, index) => (
                    <fieldset key={index}>
                      <legend>Pack line {index + 1}</legend>
                      <label>
                        Set
                        <select
                          value={l.item_id}
                          onChange={(e) => {
                            const i = summary.items.find(
                              (i) => i.id === e.target.value,
                            )!;
                            setLines(
                              lines.map((r, j) =>
                                j === index
                                  ? {
                                      ...r,
                                      item_id: i.id,
                                      price: (i.suggested_usd / 100).toFixed(2),
                                    }
                                  : r,
                              ),
                            );
                          }}
                        >
                          {sellable.map((i) => (
                            <option key={i.id} value={i.id}>
                              {i.name} ({i.available} available)
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Quantity
                        <input
                          type="number"
                          min="1"
                          step="1"
                          required
                          max={
                            summary.items.find((i) => i.id === l.item_id)
                              ?.available
                          }
                          value={l.quantity}
                          onChange={(e) =>
                            setLines(
                              lines.map((r, j) =>
                                j === index
                                  ? { ...r, quantity: e.target.value }
                                  : r,
                              ),
                            )
                          }
                        />
                      </label>
                      <label>
                        Actual USD price per pack
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          required={l.lineTotal === ""}
                          disabled={l.lineTotal !== ""}
                          value={l.price}
                          onChange={(e) =>
                            setLines(
                              lines.map((r, j) =>
                                j === index
                                  ? { ...r, price: e.target.value }
                                  : r,
                              ),
                            )
                          }
                        />
                      </label>
                      <label>
                        Exact USD line total (optional)
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={l.lineTotal}
                          placeholder="Overrides per-pack price"
                          onChange={(e) =>
                            setLines(
                              lines.map((r, j) =>
                                j === index
                                  ? { ...r, lineTotal: e.target.value }
                                  : r,
                              ),
                            )
                          }
                        />
                      </label>
                      {lines.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setLines(lines.filter((_, j) => j !== index))
                          }
                        >
                          Remove line
                        </button>
                      )}
                    </fieldset>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setLines([
                        ...lines,
                        {
                          item_id: sellable[0].id,
                          quantity: "1",
                          lineTotal: "",
                          price: (sellable[0].suggested_usd / 100).toFixed(2),
                        },
                      ])
                    }
                  >
                    Add set
                  </button>
                  <p>
                    Use the actual agreed per-pack price or an exact line total
                    after discounts. No payment is recorded until you add a
                    receipt.
                  </p>
                </>
              )}
              {mode === "receipt" && (
                <p>
                  {sale?.buyer} · Amount owed {money(due)}
                </p>
              )}
              {["supplier", "receipt", "expense"].includes(mode) && (
                <label>
                  {mode === "receipt" ? "Received by" : "Paid by"}
                  <select
                    name="person"
                    defaultValue={
                      data.identity.person === "1of1" ? "1of1" : "dread"
                    }
                  >
                    <option value="dread">dread · Joey</option>
                    <option value="1of1">1of1 · Michael</option>
                  </select>
                </label>
              )}
              {mode === "supplier" && (
                <label>
                  CAD amount paid
                  <input
                    type="number"
                    name="cad"
                    required
                    min="0.01"
                    step="0.01"
                    max={summary.cadOwed / 100}
                  />
                </label>
              )}
              {["supplier", "receipt", "expense", "price"].includes(mode) && (
                <label>
                  {mode === "price"
                    ? "Suggested USD price per pack"
                    : "Actual USD amount"}
                  <input
                    type="number"
                    name="usd"
                    required
                    min={mode === "price" ? "0" : "0.01"}
                    step="0.01"
                    max={mode === "receipt" ? due / 100 : undefined}
                    defaultValue={
                      mode === "price"
                        ? (
                            (data.items.find((i) => i.id === target)
                              ?.suggested_usd ?? 0) / 100
                          ).toFixed(2)
                        : undefined
                    }
                  />
                </label>
              )}
              {mode !== "price" && (
                <label>
                  {mode === "cancel" ? "Cancellation reason" : "Notes"}
                  <textarea
                    name="notes"
                    required={mode === "cancel" || mode === "expense"}
                    maxLength={5000}
                  />
                </label>
              )}
              {error && <p role="alert">{error}</p>}
              <div className="dbz-actions">
                <button className="primary" disabled={busy}>
                  Save
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setMode("")}
                >
                  Close
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </section>
  );
}
