import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { balances } from "../lib/ledger";
import { balanceStatement } from "../lib/balance-statement";
import { collectedProceeds } from "../lib/collected-proceeds";
import { loanSummary } from "../lib/loans";
import { eventSchema } from "../lib/model";

test("shared loans conserve principal, settle partner funding, and enforce access/atomicity", async () => {
  const db = new PGlite();
  try {
    await db.exec(
      "create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email text);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;",
    );
    for (const f of readdirSync("supabase/migrations")
      .filter((f) => f.endsWith(".sql"))
      .sort())
      await db.exec(readFileSync("supabase/migrations/" + f, "utf8"));
    const admin = randomUUID(),
      partner = randomUUID(),
      outsider = randomUUID();
    for (const [id, person] of [
      [admin, "dread"],
      [partner, "1of1"],
      [outsider, "chang"],
    ]) {
      await db.query("insert into auth.users(id) values($1)", [id]);
      await db.query("update people set auth_user_id=$1 where id=$2", [
        id,
        person,
      ]);
    }
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
      admin,
    ]);
    await db.exec("set role authenticated");
    const loan = {
      id: randomUUID(),
      borrower: "Synthetic borrower",
      owner_a: "dread" as const,
      owner_b: "1of1" as const,
      notes: "",
    };
    const request = (
      amount: number,
      kind = "advance",
      person = "dread",
      date = "2026-01-01",
    ) => ({
      id: randomUUID(),
      loan_id: loan.id,
      kind,
      occurred_on: date,
      amount_cents: amount,
      person_id: person,
      notes: "Synthetic loan movement",
    });
    let n = 0;
    const save = async (m: any, l: any = null) => {
      await db.query("select public.record_loan_movement($1,$2,$3)", [l, m, n]);
      n++;
    };
    await save(request(10000), loan);
    await save(request(2030));
    await save(request(2030));
    await save(request(5940));
    const events = async () =>
      (
        await db.query<{ payload: any }>(
          "select payload from entries order by seq",
        )
      ).rows.map((r) => eventSchema.parse(r.payload));
    assert.deepEqual(balances([], await events()), [
      { from: "1of1", to: "dread", amount: 10000 },
    ]);
    assert.equal(collectedProceeds([], await events()).total, 0);
    assert.equal(
      balanceStatement([], await events(), "1of1", "dread").rows.length,
      4,
    );
    const movements = async () =>
      (
        await db.query<any>(
          "select to_jsonb(m) as data from loan_movements m order by seq",
        )
      ).rows.map((r) => r.data);
    const ms = await movements();
    assert.equal(loanSummary(loan, ms).outstanding, 20000);
    await assert.rejects(
      db.query("select public.record_loan_movement($1,$2,$3)", [
        null,
        ms[0],
        n,
      ]),
      /already recorded/,
    );
    await assert.rejects(save(request(20001, "repayment")), /exceeds/);
    await assert.rejects(save(request(1, "advance", "chang")), /Invalid/);
    await assert.rejects(
      save(request(1, "advance", "dread", "2025-12-31")),
      /date order/,
    );
    assert.equal((await events()).length, 4);
    const e = (await events())[0];
    await assert.rejects(
      db.query("select append_entry($1,$2)", [
        {
          id: randomUUID(),
          kind: "void",
          dealId: null,
          from: e.from,
          to: e.to,
          target: e.id,
          amount: 0,
          fees: 0,
          date: "2026-01-01",
          notes: "invalid reversal",
          _postings: [],
        },
        n,
      ]),
      /Loan corrections/,
    );
    await assert.rejects(
      db.query(
        "insert into loans(id,borrower,owner_a,owner_b) values($1,'bad','dread','1of1')",
        [randomUUID()],
      ),
      /permission denied/,
    );
    await save(request(7500, "repayment"));
    await save(request(12500, "repayment"));
    assert.deepEqual(balances([], await events()), []);
    assert.equal(loanSummary(loan, await movements()).outstanding, 0);
    // Odd-cent installments fully unwind, including when the other owner receives cash.
    await save(request(1));
    await save(request(1));
    await save(request(2, "repayment"));
    assert.deepEqual(balances([], await events()), []);
    await save(request(100));
    await save(request(100, "repayment", "1of1"));
    assert.deepEqual(balances([], await events()), [
      { from: "1of1", to: "dread", amount: 100 },
    ]);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
      partner,
    ]);
    assert.equal((await db.query("select * from loans")).rows.length, 1);
    assert.equal(
      (await db.query("select * from loan_movements")).rows.length,
      11,
    );
    await assert.rejects(save(request(100)), /Admin access required/);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
      outsider,
    ]);
    assert.equal((await db.query("select * from loans")).rows.length, 0);
    assert.equal(
      (await db.query("select * from loan_movements")).rows.length,
      0,
    );
    await db.exec("reset role;set role anon");
    await assert.rejects(
      db.query("select public.record_loan_movement(null,$1,0)", [request(1)]),
      /permission denied/,
    );
    await db.exec("reset role");
    assert.equal(
      (
        await db.query(
          "select transaction_id from ledger_entries group by transaction_id having sum(amount_cents)<>0",
        )
      ).rows.length,
      0,
    );
  } finally {
    await db.close();
  }
});
