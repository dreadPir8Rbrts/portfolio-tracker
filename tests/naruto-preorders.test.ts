import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID as uuid } from "node:crypto";
import { summarize, Book, csv } from "../lib/naruto-preorders";

test("two partners share a separate preorder book with atomic payments", async () => {
  const db = new PGlite();
  try {
    await db.exec(
      "create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email text);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;",
    );
    for (const f of readdirSync("supabase/migrations")
      .filter((f) => f.endsWith(".sql"))
      .sort())
      await db.exec(readFileSync("supabase/migrations/" + f, "utf8"));
    const users = { dread: uuid(), "1of1": uuid(), chang: uuid() };
    for (const [person, id] of Object.entries(users)) {
      await db.query("insert into auth.users(id) values($1)", [id]);
      await db.query("update people set auth_user_id=$1 where id=$2", [
        id,
        person,
      ]);
    }
    const login = async (person: keyof typeof users) => {
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
        users[person],
      ]);
      await db.exec("set role authenticated");
    };
    const read = async () =>
      (
        await db.query<{ book: Book }>(
          "select public.naruto_preorder_read() book",
        )
      ).rows[0].book;
    const write = (input: object) =>
      db.query("select public.naruto_preorder_write($1)", [
        JSON.stringify(input),
      ]);
    const id = uuid(),
      base = { partner: "dread", paid_on: "2026-12-23" };
    const order = {
      ...base,
      id,
      kind: "create",
      revision: 0,
      name: "Test",
      email: "test@example.org",
      street: "Test Street",
      city: "Test",
      state: "NJ",
      zipcode: "01234",
      quantity: 1,
      price: 275000,
      cost: 175000,
      status: "pending",
      amount: 275000,
    };
    await login("dread");
    await write(order);
    await assert.rejects(write(order), /Refresh/);
    await assert.rejects(
      db.exec("delete from public.naruto_preorders"),
      /permission denied/,
    );
    const first = summarize(await read());
    assert.deepEqual(
      [
        first.cases,
        first.revenue,
        first.collected,
        first.remaining,
        first.expected,
        first.realized,
        first.balance,
      ],
      [1, 275000, 275000, 175000, 100000, 0, null],
    );
    assert.equal(first.accounts[0].cash, 275000);
    await login("chang");
    assert.equal(await read(), null);
    assert.equal(
      (await db.query("select * from naruto_preorders")).rows.length,
      0,
    );
    await assert.rejects(write({ ...order, revision: 1 }), /Access denied/);
    await login("1of1");
    const move = (
      kind: string,
      amount: number,
      revision: number,
      partner = "dread",
    ) =>
      write({
        ...base,
        id: uuid(),
        order_id: id,
        partner,
        kind,
        amount,
        revision,
      });
    await assert.rejects(move("payment", 1, 1), /exceed/);
    await assert.rejects(move("refund", 275001, 1), /exceeds/);
    await write({ ...order, kind: "edit", revision: 1, status: "delivered" });
    assert.equal(summarize(await read()).realized, 100000);
    await move("supplier", 175000, 2, "1of1");
    assert.equal(summarize(await read()).balance, 225000);
    await move("reimbursement", 175000, 3);
    await move("distribution", 50000, 4);
    assert.equal(summarize(await read()).balance, 0);
    await move("shipping", 501, 5);
    await move("refund", 500, 6);
    const result = summarize(await read());
    assert.equal(result.realized, 98999);
    assert.equal(
      result.accounts[0].realized + result.accounts[1].realized,
      98999,
    );
    assert.equal(result.due, 0);
    await assert.rejects(
      write({ ...order, kind: "edit", revision: 7, status: "cancelled" }),
      /Refund/,
    );
    await move("refund", 274500, 7);
    await write({ ...order, kind: "edit", revision: 8, status: "cancelled" });
    await write({
      ...order,
      id: uuid(),
      price: 250000,
      quantity: 2,
      amount: 0,
      revision: 9,
    });
    const next = await read();
    const second = next.orders.find((o) => o.id !== id)!;
    await write({
      ...base,
      id: uuid(),
      kind: "payment",
      order_id: second.id,
      amount: 100000,
      revision: 10,
    });
    await write({
      ...base,
      id: uuid(),
      kind: "payment",
      order_id: second.id,
      amount: 50000,
      partner: "1of1",
      revision: 11,
    });
    await write({
      kind: "settings",
      revision: 12,
      target: 120,
      price: 300000,
      cost: 180000,
    });
    const partial = summarize(await read());
    assert.deepEqual(
      [partial.due, partial.cases, partial.cost],
      [350000, 2, 350000],
    );
    await db.exec("reset role");
    for (const table of [
      "deals",
      "entries",
      "transactions",
      "ledger_entries",
      "dbz_orders",
    ])
      assert.equal((await db.query("select * from " + table)).rows.length, 0);
  } finally {
    await db.close();
  }
});
test("protect customer exports from spreadsheet formulas", () =>
  assert.equal(csv([["=1+1", 'a"b']]), '"\'=1+1","a""b"'));
