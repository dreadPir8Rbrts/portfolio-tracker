"use client";
import { useRef, useState } from "react";
import { Data, PersonId, people, ids, money, parseMoney } from "@/lib/model";
import { Loan, LoanRequest, loanRequestSchema, loanSummary } from "@/lib/loans";
export default function LoansPanel({
  data,
  onSave,
  demo = false,
}: {
  data: Data;
  onSave: (r: LoanRequest) => Promise<void>;
  demo?: boolean;
}) {
  const [editing, setEditing] = useState<Loan | "new" | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const pending = useRef<string | null>(null);
  const newLoanId = useRef("");
  const loans = data.loans ?? [];
  async function submit(form: HTMLFormElement) {
    if (busy || !editing) return;
    setError("");
    setBusy(true);
    try {
      const f = new FormData(form);
      const isNew = editing === "new";
      const lid = isNew ? String(f.get("loan_id")) : editing.id;
      const request = loanRequestSchema.parse({
        loan: isNew
          ? {
              id: lid,
              borrower: f.get("borrower"),
              owner_a: f.get("owner_a"),
              owner_b: f.get("owner_b"),
              notes: "",
            }
          : null,
        movement: {
          id: pending.current ?? (pending.current = crypto.randomUUID()),
          loan_id: lid,
          kind: isNew ? "advance" : f.get("kind"),
          occurred_on: f.get("date"),
          amount_cents: parseMoney(f.get("amount")),
          person_id: f.get("person"),
          notes: f.get("notes"),
        },
      });
      await onSave(request);
      pending.current = null;
      setEditing(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <h2>Shared loans</h2>
          <p>
            Principal advanced, repayments, and the amount still owed by each
            borrower.
          </p>
        </div>
        {data.admin && !demo && (
          <button
            className="primary"
            onClick={() => {
              newLoanId.current = crypto.randomUUID();
              setEditing("new");
              pending.current = null;
              setError("");
            }}
          >
            New loan
          </button>
        )}
      </div>
      <div className="panel-body">
        {demo && <p>Loan entry is available in the signed-in app.</p>}
        {editing && (
          <form
            key={typeof editing === "string" ? editing : editing.id}
            onSubmit={(e) => {
              e.preventDefault();
              void submit(e.currentTarget);
            }}
            className="form-grid"
          >
            <h3>
              {editing === "new"
                ? "New shared loan — first advance"
                : editing.borrower}
            </h3>
            {editing === "new" ? (
              <>
                <input type="hidden" name="loan_id" value={newLoanId.current} />
                <label>
                  Borrower
                  <input name="borrower" required maxLength={200} />
                </label>
                <label>
                  First owner (50%)
                  <select name="owner_a" defaultValue="dread">
                    {ids.map((p) => (
                      <option key={p} value={p}>
                        {people[p]} ({p})
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Second owner (50%)
                  <select name="owner_b" defaultValue="1of1">
                    {ids.map((p) => (
                      <option key={p} value={p}>
                        {people[p]} ({p})
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : (
              <label>
                Movement
                <select name="kind">
                  <option value="advance">Advance to borrower</option>
                  <option value="repayment">
                    Principal repayment from borrower
                  </option>
                </select>
              </label>
            )}
            <label>
              Paid by / repayment received by
              <select
                name="person"
                defaultValue={editing === "new" ? "dread" : editing.owner_a}
              >
                {(editing === "new"
                  ? ids
                  : [editing.owner_a, editing.owner_b]
                ).map((p) => (
                  <option key={p} value={p}>
                    {people[p]} ({p})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Date
              <input
                name="date"
                type="date"
                required
                min={
                  editing === "new"
                    ? undefined
                    : loanSummary(editing, data.loanMovements ?? []).history.at(
                        -1,
                      )?.occurred_on
                }
              />
            </label>
            <label>
              Full amount (USD)
              <input
                name="amount"
                inputMode="decimal"
                required
                placeholder="0.00"
              />
            </label>
            <label>
              Note
              <textarea name="notes" required maxLength={5000} />
            </label>
            <p>
              Ownership is 50/50. The full amount updates principal; only the
              other owner’s share updates partner debt. Enter movements in date
              order.
            </p>
            {error && <p role="alert">{error}</p>}
            <button className="primary" disabled={busy}>
              {busy ? "Saving…" : "Record movement"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setEditing(null);
                pending.current = null;
              }}
            >
              Cancel
            </button>
          </form>
        )}
        {!loans.length && <p>No shared loans recorded.</p>}
        {loans.map((l) => {
          const s = loanSummary(l, data.loanMovements ?? []);
          return (
            <section key={l.id} className="panel">
              <div className="panel-heading">
                <div>
                  <h3>{l.borrower}</h3>
                  <p>
                    {people[l.owner_a]} / {people[l.owner_b]} · 50/50 ·{" "}
                    {s.outstanding === 0 ? "Repaid" : "Outstanding"}
                  </p>
                </div>
                {data.admin && !demo && (
                  <button
                    onClick={() => {
                      setEditing(l);
                      setError("");
                      pending.current = null;
                    }}
                  >
                    Record advance / repayment
                  </button>
                )}
              </div>
              <div className="panel-body">
                <p>
                  Advanced: <strong>{money(s.advanced)}</strong> · Repaid:{" "}
                  <strong>{money(s.repaid)}</strong> · Still owed:{" "}
                  <strong>{money(s.outstanding)}</strong>
                </p>
                <p>
                  Receivable shares: {people[l.owner_a]}{" "}
                  {money(s.shares[l.owner_a] ?? 0)} · {people[l.owner_b]}{" "}
                  {money(s.shares[l.owner_b] ?? 0)}
                </p>
                {l.notes && <p>{l.notes}</p>}
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Type</th>
                        <th>Paid / received by</th>
                        <th>Full amount</th>
                        <th>Outstanding</th>
                        <th>Note</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.history.map((m) => (
                        <tr key={m.id}>
                          <td>{m.occurred_on}</td>
                          <td>
                            {m.kind === "advance" ? "Advance" : "Repayment"}
                          </td>
                          <td>{people[m.person_id as PersonId]}</td>
                          <td>{money(m.amount_cents)}</td>
                          <td>{money(m.outstanding)}</td>
                          <td>{m.notes}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </section>
  );
}
