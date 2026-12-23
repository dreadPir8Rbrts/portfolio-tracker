"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  Box,
  Download,
  Plus,
  Settings2,
  X,
  ArrowUpRight,
  Search,
} from "lucide-react";
import {
  summarize,
  partners,
  names,
  kinds,
  other,
  csv,
  type Partner,
  type Book,
  type Kind,
  type Order,
} from "@/lib/naruto-preorders";
import "./naruto-preorders.css";

const endpoint = "/api/naruto-preorders";
const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const usd = (n: number) => dollars.format(n / 100);
const fixed = (n: number) => (n / 100).toFixed(2);
const today = () =>
  new Date().toLocaleDateString("sv-SE", { timeZone: "America/Puerto_Rico" });
const tabs = [
  "Overview",
  "Preorders",
  "Expenses & Payments",
  "Partner Balances",
];
type FormMode = "create" | "edit" | "activity" | "settings";
type Editor = { mode: FormMode; order?: Order; kind?: Kind };
type Summary = ReturnType<typeof summarize>;
function download(name: string, rows: (string | number)[][]) {
  const url = URL.createObjectURL(
    new Blob([csv(rows)], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "naruto-" + name + "-" + today() + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportOrders(rows: Summary["rows"]) {
  download("preorders", [
    [
      "Name",
      "Street Address",
      "City",
      "State",
      "Zipcode",
      "Email",
      "Amount paid",
      "Paid to",
      "Date paid",
      "Cases",
      "Price per case",
      "Cost per case",
      "Order total",
      "Balance remaining",
      "Payment status",
      "Fulfillment status",
      "Tracking number",
      "Date shipped",
      "Notes",
      "Order ID",
    ],
    ...rows.map((o) => [
      o.name,
      o.street,
      o.city,
      o.state,
      o.zipcode,
      o.email,
      fixed(o.received),
      o.receipts
        .filter((r) => r.kind === "payment")
        .map((r) => names[r.partner])
        .join(" / "),
      o.receipts
        .filter((r) => r.kind === "payment")
        .map((r) => r.paid_on)
        .join(" / "),
      o.quantity,
      fixed(o.price),
      fixed(o.cost),
      fixed(o.total),
      fixed(o.due),
      o.paymentStatus,
      o.status,
      o.tracking,
      o.shipped ?? "",
      o.notes,
      o.id,
    ]),
  ]);
}
function PartnerSelect({ viewer }: { viewer: Partner }) {
  return (
    <select name="partner" defaultValue={viewer}>
      {partners.map((p) => (
        <option key={p} value={p}>
          {names[p]}
        </option>
      ))}
    </select>
  );
}
function Money({
  name,
  value,
  label,
  minimum = 0,
}: {
  name: string;
  value?: number;
  label: string;
  minimum?: number;
}) {
  return (
    <label>
      {label}
      <input
        required
        name={name}
        inputMode="decimal"
        type="number"
        step=".01"
        min={minimum}
        defaultValue={value === undefined ? undefined : fixed(value)}
      />
    </label>
  );
}
function EditorDialog({
  editor,
  book,
  viewer,
  close,
  saved,
}: {
  editor: Editor;
  book: Book;
  viewer: Partner;
  close: () => void;
  saved: () => void;
}) {
  const { mode, order: o } = editor;
  const { settings } = book;
  const dialog = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<Kind>(editor.kind ?? "payment");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState(o?.status ?? "pending");
  const [selected, setSelected] = useState(o?.id ?? "");
  const [id] = useState(() => crypto.randomUUID());
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const transfer = kind === "distribution" || kind === "reimbursement";
  const customer = kind === "payment" || kind === "refund";
  const row = summarize(book).rows.find((r) => r.id === selected);
  const title = {
    create: "New preorder",
    edit: "Order details",
    activity: "Record transaction",
    settings: "Pricing & target",
  }[mode];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = Object.fromEntries(
      new FormData(event.currentTarget),
    ) as Record<string, string>;
    const input: Record<string, unknown> = {
      ...data,
      kind: mode === "activity" ? kind : mode,
      id: mode === "edit" ? o?.id : id,
      revision: settings.revision,
    };
    for (const field of ["price", "cost", "amount"])
      if (field in data) input[field] = Math.round(Number(data[field]) * 100);
    for (const field of ["quantity", "target"])
      if (field in data) input[field] = Number(data[field]);
    for (const field of ["shipped", "order_id", "paid_on"])
      if (!data[field]) delete input[field];
    setBusy(true);
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!res.ok) throw Error((await res.json()).error);
      saved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save");
      setBusy(false);
    }
  }
  return (
    <dialog
      aria-label={title}
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="np-row">
        <h2>{title}</h2>
        <button aria-label="Close" disabled={busy} onClick={close}>
          <X size={20} />
        </button>
      </div>
      <form onSubmit={submit}>
        {mode === "settings" && (
          <>
            <p>
              Price and cost changes apply to new orders. The target does not
              limit sales.
            </p>
            <label>
              Case target
              <input
                type="number"
                name="target"
                defaultValue={settings.target}
                min="1"
                max="100000"
                required
              />
            </label>
          </>
        )}
        {(mode === "create" || mode === "edit") && (
          <>
            <div className="np-fields">
              <label>
                Name
                <input
                  name="name"
                  required
                  maxLength={200}
                  defaultValue={o?.name}
                />
              </label>
              <label>
                Email
                <input
                  name="email"
                  type="email"
                  required
                  maxLength={254}
                  defaultValue={o?.email}
                />
              </label>
            </div>
            <label>
              Street address
              <input
                required
                name="street"
                maxLength={300}
                defaultValue={o?.street}
              />
            </label>
            <div className="np-fields">
              <label>
                City
                <input required name="city" defaultValue={o?.city} />
              </label>
              <label>
                State
                <input required name="state" defaultValue={o?.state} />
              </label>
              <label>
                Zipcode
                <input required name="zipcode" defaultValue={o?.zipcode} />
              </label>
              <label>
                Cases
                <input
                  required
                  type="number"
                  name="quantity"
                  min="1"
                  max="10000"
                  defaultValue={o?.quantity ?? 1}
                />
              </label>
            </div>
          </>
        )}
        {mode !== "activity" && (
          <div className="np-fields">
            <Money
              name="price"
              label="Price per case ($)"
              value={o?.price ?? settings.price}
              minimum={0.01}
            />
            <Money
              name="cost"
              label="Cost per case ($)"
              value={o?.cost ?? settings.cost}
            />
          </div>
        )}
        {(mode === "create" || mode === "edit") && (
          <>
            <div className="np-fields">
              <label>
                Fulfillment
                <select
                  name="status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as Order["status"])}
                >
                  {["pending", "shipped", "delivered", "cancelled"].map((s) => (
                    <option key={s} value={s}>
                      {s[0].toUpperCase() + s.slice(1)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Date shipped
                <input
                  name="shipped"
                  type="date"
                  required={status === "shipped"}
                  defaultValue={o?.shipped ?? ""}
                />
              </label>
            </div>
            <label>
              Tracking number
              <input name="tracking" defaultValue={o?.tracking} />
            </label>
            {mode === "edit" && row && (
              <section className="np-inset">
                <b>
                  {usd(row.received)} collected · {usd(row.due)} due
                </b>
                {row.receipts.map((m) => (
                  <small key={m.id}>
                    {m.paid_on} · {kinds[m.kind]} · {names[m.partner]} ·{" "}
                    {usd(m.amount)}
                  </small>
                ))}
                <small>
                  Record installments and refunds under Expenses & Payments.
                </small>
              </section>
            )}
          </>
        )}
        {mode === "activity" && (
          <>
            <label>
              Transaction type
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as Kind)}
              >
                {(Object.keys(kinds) as Kind[]).map((k) => (
                  <option key={k} value={k}>
                    {kinds[k]}
                  </option>
                ))}
              </select>
            </label>
            {!transfer && (
              <label>
                Preorder
                <select
                  name="order_id"
                  value={selected}
                  onChange={(e) => setSelected(e.target.value)}
                  required={customer}
                >
                  <option value="">
                    {customer ? "Choose an order" : "Business-wide"}
                  </option>
                  {book.orders
                    .filter((r) => r.status !== "cancelled")
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} · {r.quantity} cases ·{" "}
                        {usd(r.quantity * r.price)} · {r.id.slice(0, 6)}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {customer && row && (
              <p>
                {usd(row.received)} collected · {usd(row.due)} remaining.
                Refunds reduce revenue without reopening paid amounts.
              </p>
            )}
            {transfer && (
              <p>
                Record a transfer already sent to the other partner. This only
                affects cash held in this business.
              </p>
            )}
            {kind === "supplier" && (
              <p>
                Supplier payments reduce remaining funding. Product costs are
                already included in profit.
              </p>
            )}
          </>
        )}
        {(mode === "activity" || mode === "create") && (
          <>
            {mode === "create" && <h3>Initial payment</h3>}
            <Money
              name="amount"
              label="Amount paid ($)"
              value={mode === "create" ? 0 : undefined}
              minimum={mode === "create" ? 0 : 0.01}
            />
            <div className="np-fields">
              <label>
                {mode === "create" || kind === "payment"
                  ? "Paid to"
                  : "Paid by"}
                <PartnerSelect viewer={viewer} />
              </label>
              <label>
                Date paid
                <input
                  name="paid_on"
                  type="date"
                  defaultValue={today()}
                  required
                />
              </label>
            </div>
          </>
        )}
        {mode !== "settings" && (
          <label>
            Notes
            <textarea
              name="notes"
              maxLength={3000}
              defaultValue={o && mode === "edit" ? o.notes : ""}
            />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="np-main" disabled={busy}>
          {busy
            ? "Saving…"
            : mode === "create"
              ? "Create preorder"
              : mode === "activity"
                ? "Record transaction"
                : "Save changes"}
        </button>
      </form>
    </dialog>
  );
}

export default function Preorders({ viewer }: { viewer: Partner }) {
  const [book, setBook] = useState<Book>();
  const [error, setError] = useState("");
  const [tab, setTab] = useState(0);
  const [editor, edit] = useState<Editor>();
  const [query, search] = useState("");
  const [recipient, filter] = useState("");
  const [notice, setNotice] = useState("");
  async function load() {
    setError("");
    try {
      const res = await fetch(endpoint, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw Error(data.error);
      setBook(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load preorders");
    }
  }
  useEffect(() => {
    void load();
  }, []);
  if (!book || error)
    return (
      <main className="np">
        <a href="/">← Ledger</a>
        <p role="status">{error || "Loading preorders…"}</p>
        {error && <button onClick={load}>Retry</button>}
      </main>
    );
  const s = summarize(book);
  const activeCount = s.rows.filter((o) => o.status !== "cancelled").length;
  const target = book.settings.target;
  const pct = (100 * s.cases) / target;
  const rows = s.rows.filter(
    (o) =>
      (o.name + " " + o.email)
        .toLowerCase()
        .includes(query.trim().toLowerCase()) &&
      (!recipient ||
        o.receipts.some(
          (m) => m.kind === "payment" && m.partner === recipient,
        )),
  );
  const customer = (id?: string | null) =>
    book.orders.find((o) => o.id === id)?.name ?? "";
  const history = s.activity.map((m) => [
    m.paid_on,
    kinds[m.kind],
    customer(m.order_id),
    names[m.partner],
    m.kind === "distribution" || m.kind === "reimbursement"
      ? names[other(m.partner)]
      : "",
    fixed(m.amount),
    m.notes,
    m.order_id ?? "",
    m.id,
  ]);
  const table = (list: Summary["rows"]) => (
    <div className="np-scroll">
      <table>
        <thead>
          <tr>
            {[
              "Customer",
              "Cases",
              "Order total",
              "Net paid",
              "Due",
              "Payment",
              "Fulfillment",
              "",
            ].map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {list.map((o) => (
            <tr key={o.id}>
              <td>
                <button
                  className="np-link"
                  onClick={() => edit({ mode: "edit", order: o })}
                >
                  {o.name} <ArrowUpRight size={14} />
                </button>
                <small>
                  {o.city}, {o.state}
                </small>
              </td>
              <td>{o.quantity}</td>
              <td>{usd(o.total)}</td>
              <td>
                {usd(o.received)}
                <small>
                  {[
                    ...new Set(
                      o.receipts
                        .filter((m) => m.kind === "payment")
                        .map((m) => names[m.partner]),
                    ),
                  ].join(", ")}
                </small>
              </td>
              <td>{usd(o.due)}</td>
              <td>
                <span className="np-pill">{o.paymentStatus}</span>
              </td>
              <td className="np-status">{o.status}</td>
              <td>
                {o.status !== "cancelled" && (
                  <button
                    className="np-line"
                    onClick={() =>
                      edit({
                        mode: "activity",
                        order: o,
                        kind: o.due ? "payment" : "refund",
                      })
                    }
                  >
                    {o.due ? "Add payment" : "Refund"}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!list.length && <p className="np-pad">No matching preorders.</p>}
    </div>
  );
  const metrics = (values: [string, number][]) => (
    <div className="np-stats">
      {values.map(([label, value]) => (
        <div key={label}>
          <small>{label}</small>
          <strong>{usd(value)}</strong>
        </div>
      ))}
    </div>
  );
  const details = (values: [string, number][]) =>
    values.map(([label, value]) => (
      <div className="np-row np-detail" key={label}>
        <span>{label}</span>
        <b>{usd(value)}</b>
      </div>
    ));
  return (
    <main className="np">
      <div className="np-row np-top">
        <a href="/">
          <ArrowLeft size={15} /> Ninjadex Ledger
        </a>
        <button onClick={() => edit({ mode: "settings" })}>
          <Settings2 size={16} /> Pricing & target
        </button>
      </div>
      <header className="np-row">
        <div>
          <div className="np-eyebrow">
            <Box size={16} /> Case preorders · 50/50
          </div>
          <h1>2027 Naruto TCG Cases</h1>
        </div>
        <button className="np-main" onClick={() => edit({ mode: "create" })}>
          <Plus size={17} /> New preorder
        </button>
      </header>
      <nav aria-label="Preorder sections">
        {tabs.map((t, i) => (
          <button
            key={t}
            aria-current={i === tab ? "page" : undefined}
            onClick={() => {
              setTab(i);
              setNotice("");
            }}
          >
            {t}
          </button>
        ))}
      </nav>
      {notice && <p role="status">{notice}</p>}
      {tab === 0 && (
        <>
          <section className="np-goal">
            <div className="np-row">
              <div>
                <small>
                  Cases ordered · {activeCount} active{" "}
                  {activeCount === 1 ? "preorder" : "preorders"}
                </small>
                <strong>
                  {s.cases} <span>/ {target}</span>
                </strong>
              </div>
              <b>{Number(pct.toFixed(2))}% of goal</b>
            </div>
            <progress
              max={target}
              value={Math.min(target, s.cases)}
              aria-label="Case target"
            />
            <div className="np-row">
              <span>
                {usd(book.settings.price)} standard price ·{" "}
                {usd(book.settings.cost)} cost per case
              </span>
              <span>
                {usd(target * (book.settings.price - book.settings.cost))}{" "}
                target gross profit
              </span>
            </div>
          </section>
          {metrics([
            ["Sales after refunds", s.revenue],
            ["Collected", s.collected],
            ["Expected profit", s.expected],
            ["Realized profit", s.realized],
          ])}
          <div className="np-grid">
            <section className="np-pad">
              <h2>Funding</h2>
              {details([
                ["Customer balance due", s.due],
                ["Expected product cost", s.cost],
                ["Paid to supplier", s.supplier],
                [
                  s.supplier > s.cost
                    ? "Supplier overpayment"
                    : "Remaining supplier cost",
                  Math.abs(s.cost - s.supplier),
                ],
                ["Other expenses", s.fees],
              ])}
            </section>
            <section className="np-pad">
              <h2>Profit split</h2>
              {s.accounts.map((a) => (
                <div key={a.partner} className="np-detail np-row">
                  <div>
                    <b>{names[a.partner]}</b>
                    <small>{usd(a.realized)} realized</small>
                  </div>
                  <strong>{usd(a.expected)} expected</strong>
                </div>
              ))}
              <p>
                Profit is realized on delivery. Gross margin before additional
                expenses is{" "}
                {s.revenue
                  ? (((s.revenue - s.cost) * 100) / s.revenue).toFixed(2) + "%"
                  : "—"}
                .
              </p>
              <button className="np-link" onClick={() => setTab(3)}>
                Partner balances <ArrowUpRight size={15} />
              </button>
            </section>
          </div>
          <section>
            <div className="np-row np-pad">
              <h2>Recent preorders</h2>
              <button className="np-link" onClick={() => setTab(1)}>
                All orders →
              </button>
            </div>
            {table(s.rows.slice(0, 5))}
          </section>
        </>
      )}
      {tab === 1 && (
        <section>
          <div className="np-row np-pad">
            <div className="np-search">
              <Search size={17} />
              <input
                type="search"
                aria-label="Search by name or email"
                placeholder="Search name or email"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </div>
            <select
              aria-label="Payment recipient"
              value={recipient}
              onChange={(e) => filter(e.target.value)}
            >
              <option value="">All recipients</option>
              {partners.map((p) => (
                <option key={p} value={p}>
                  {names[p]}
                </option>
              ))}
            </select>
            <button className="np-line" onClick={() => exportOrders(rows)}>
              <Download size={15} /> Export CSV
            </button>
          </div>
          {table(rows)}
        </section>
      )}
      {tab === 2 && (
        <section>
          <div className="np-row np-pad">
            <h2>Transaction history</h2>
            <button
              className="np-line"
              onClick={() =>
                download("transactions", [
                  [
                    "Date",
                    "Type",
                    "Customer",
                    "Partner",
                    "Transfer to",
                    "Amount",
                    "Notes",
                    "Order ID",
                    "Transaction ID",
                  ],
                  ...history,
                ])
              }
            >
              <Download size={15} /> Export CSV
            </button>
            <button
              className="np-main"
              onClick={() => edit({ mode: "activity" })}
            >
              Record transaction
            </button>
          </div>
          <div className="np-scroll">
            <table>
              <thead>
                <tr>
                  {[
                    "Date",
                    "Transaction",
                    "Customer",
                    "Partner",
                    "Amount",
                    "Notes",
                  ].map((t) => (
                    <th key={t}>{t}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {history.map(
                  ([date, kind, name, partner, to, amount, notes, , id]) => (
                    <tr key={id}>
                      <td>{date}</td>
                      <td>{kind}</td>
                      <td>{name || "—"}</td>
                      <td>
                        {partner}
                        {to && " → " + to}
                      </td>
                      <td>{usd(Math.round(Number(amount) * 100))}</td>
                      <td className="np-note">{notes}</td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
          {!history.length && <p className="np-pad">No transactions yet.</p>}
        </section>
      )}
      {tab === 3 && (
        <>
          <section className="np-pad">
            <div className="np-eyebrow">Business settlement</div>
            <h2>
              {s.balance === null
                ? "Settlement pending"
                : s.balance === 0
                  ? "Settled"
                  : (s.balance > 0 ? "Dread owes 1of1 " : "1of1 owes Dread ") +
                    usd(Math.abs(s.balance))}
            </h2>
            {s.balance === null && (
              <div className="np-detail">
                <small>
                  {usd(s.remaining)} remaining supplier cost · {usd(s.due)}{" "}
                  customer balance due ·{" "}
                  {
                    s.rows.filter(
                      (o) => o.status === "pending" || o.status === "shipped",
                    ).length
                  }{" "}
                  awaiting delivery
                </small>
                {s.supplier > s.cost && (
                  <small>
                    Supplier payments exceed expected product cost by{" "}
                    {usd(s.supplier - s.cost)}. Reconcile costs before
                    settlement.
                  </small>
                )}
              </div>
            )}
            <p>
              Settlement is calculated after delivery, full collection and
              supplier funding. Reimbursements and distributions move cash
              between partners without changing profit.
            </p>
            <button
              className="np-line"
              onClick={() => edit({ mode: "activity", kind: "reimbursement" })}
            >
              Record partner transfer
            </button>
          </section>
          <div className="np-grid">
            {s.accounts.map((a) => (
              <section className="np-pad" key={a.partner}>
                <h2>{names[a.partner]} · 50%</h2>
                {details([
                  ["Customer payments", a.collected],
                  ["Refunds paid", a.refunded],
                  ["Supplier payments", a.funded],
                  ["Other expenses", a.spent],
                  ["Transfers sent", a.sent],
                  ["Transfers received", a.incoming],
                  ["Net cash held", a.cash],
                  ["Expected profit", a.expected],
                  ["Realized profit", a.realized],
                ])}
              </section>
            ))}
          </div>
        </>
      )}
      <footer>
        USD · Separate business accounting · Personal portfolio balances are
        unaffected.
      </footer>
      {editor && (
        <EditorDialog
          book={book}
          viewer={viewer}
          editor={editor}
          close={() => edit(undefined)}
          saved={() => {
            edit(undefined);
            setNotice("Saved successfully.");
            setBook(undefined);
            void load();
          }}
        />
      )}
    </main>
  );
}
