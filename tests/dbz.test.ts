import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { randomUUID as uuid } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dbzSummary, type DbzData } from "../lib/dbz";
import { balances } from "../lib/ledger";
test("Booster packs with fixed USD and partial FX funding, permissions, inventory, receipts, cancellation and cost finalization", async () => {
  const db = new PGlite();
  try {
    await db.exec(
      "create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email text);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;",
    );
    for (const f of readdirSync("supabase/migrations")
      .filter((f) => f.endsWith(".sql"))
      .sort())
      await db.exec(readFileSync("supabase/migrations/" + f, "utf8"));
    const admin = uuid(),
      michael = uuid(),
      outsider = uuid();
    for (const [id, p] of [
      [admin, "dread"],
      [michael, "1of1"],
      [outsider, "chang"],
    ]) {
      await db.query("insert into auth.users(id) values($1)", [id]);
      await db.query("update people set auth_user_id=$1 where id=$2", [id, p]);
    }
    const login = async (id: string) => {
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
        id,
      ]);
      await db.exec("set role authenticated");
    };
    const unlinked = uuid();
    await db.query("insert into auth.users(id) values($1)", [unlinked]);
    await login(unlinked);
    await assert.rejects(
      db.query("select public.dbz_write($1)", [
        { id: uuid(), order_id: uuid(), kind: "sale", date: "2026-01-01" },
      ]),
      /access/,
    );
    await login(admin);
    const order = uuid(),
      item = uuid();
    const request = (kind: string, extra: object = {}) => ({
      id: uuid(),
      order_id: order,
      kind,
      date: "2026-01-01",
      ...extra,
    });
    const save = async (r: object) =>
      db.query("select public.dbz_write($1)", [r]);
    const initial = request("create", {
      person: "dread",
      cad_total: 10000,
      cad: 7500,
      usd: 6000,
      items: [
        {
          id: item,
          name: "Synthetic packs",
          quantity: 10,
          cad_unit: 1000,
          suggested_usd: 2000,
          original_usd: 650,
        },
      ],
    });
    await save(initial);
    await save(initial);
    const payloads = async () => ({
      deals: (await db.query<any>("select payload from deals")).rows.map(
        (r) => r.payload,
      ),
      events: (
        await db.query<any>("select payload from entries order by seq")
      ).rows.map((r) => r.payload),
    });
    let data = await payloads();
    assert.equal(data.events.length, 1);
    assert.equal(data.deals[0].cost, 8000);
    assert.equal(balances(data.deals, data.events)[0].amount, 3000);
    await save(
      request("disposition", { item_id: item, disposition: "personal" }),
    );
    const kept = await payloads();
    assert.deepEqual(kept, data);
    assert.equal(
      (
        await db.query<any>(
          "select quantity,disposition from dbz_items where id=$1",
          [item],
        )
      ).rows[0].quantity,
      10,
    );
    await login(michael);
    await assert.rejects(
      save(
        request("sale", {
          buyer: "Blocked",
          lines: [{ item_id: item, quantity: 1, unit_usd: 100 }],
        }),
      ),
      /personal use/,
    );
    await assert.rejects(
      save(request("disposition", { item_id: item, disposition: "resale" })),
      /Admin/,
    );
    await login(admin);
    await save(
      request("disposition", { item_id: item, disposition: "resale" }),
    );
    await login(michael);
    await assert.rejects(
      save(request("supplier", { person: "dread", cad: 2500, usd: 2200 })),
      /Admin/,
    );
    const preorder = request("sale", {
      date: "2025-12-31",
      buyer: "Exact discounted preorder",
      lines: [{ item_id: item, quantity: 3, line_total: 62500 }],
    });
    await save(preorder);
    const exact = (
      await db.query<any>(
        "select unit_usd,line_total from dbz_lines where sale_id=$1",
        [preorder.id],
      )
    ).rows[0];
    assert.equal(exact.line_total, 62500);
    assert.equal(exact.unit_usd, null);
    await login(admin);
    await assert.rejects(
      save(request("ship", { sale_id: preorder.id, date: "2025-12-31" })),
      /Date precedes|Shipment/,
    );
    await save(
      request("cancel", {
        sale_id: preorder.id,
        notes: "Cancelled test reservation",
      }),
    );
    await login(michael);
    const sale = request("sale", {
      date: "2025-12-31",
      buyer: "Synthetic buyer",
      lines: [{ item_id: item, quantity: 4, unit_usd: 2000 }],
    });
    await save(sale);
    await assert.rejects(
      save(
        request("sale", {
          buyer: "Too many",
          lines: [{ item_id: item, quantity: 7, unit_usd: 2000 }],
        }),
      ),
      /remaining/,
    );
    await assert.rejects(
      save(
        request("sale", {
          buyer: "Duplicate lines",
          lines: [
            { item_id: item, quantity: 1, unit_usd: 1 },
            { item_id: item, quantity: 1, unit_usd: 1 },
          ],
        }),
      ),
    );
    await save(
      request("receipt", {
        sale_id: sale.id,
        person: "dread",
        usd: 3000,
        date: "2025-12-31",
      }),
    );
    await assert.rejects(
      save(
        request("receipt", { sale_id: sale.id, person: "dread", usd: 6000 }),
      ),
      /exceeds/,
    );
    await save(
      request("receipt", { sale_id: sale.id, person: "1of1", usd: 5000 }),
    );
    data = await payloads();
    assert.equal(balances(data.deals, data.events)[0].amount, 4000);
    await assert.rejects(
      db.query(
        "insert into dbz_items(id,order_id,name,quantity,cad_unit,suggested_usd,original_usd) values($1,$2,$3,1,1,1,1)",
        [uuid(), order, "Bad"],
      ),
      /permission/,
    );
    await login(outsider);
    assert.equal((await db.query("select * from dbz_orders")).rows.length, 0);
    await assert.rejects(
      save(request("sale", { buyer: "Bad", lines: [] })),
      /access/,
    );
    await login(admin);
    await save(request("supplier", { person: "dread", cad: 2500, usd: 2200 }));
    const beforeShip = await payloads();
    await save(request("ship", { sale_id: sale.id }));
    assert.deepEqual(await payloads(), beforeShip);
    await assert.rejects(
      save(request("ship", { sale_id: sale.id })),
      /Shipment/,
    );
    data = await payloads();
    assert.equal(data.deals[0].cost, 8200);
    assert.equal(data.deals[0].costProvisional, false);
    assert.equal(balances(data.deals, data.events)[0].amount, 5100);
    await assert.rejects(
      save(request("supplier", { person: "dread", cad: 1, usd: 1 })),
      /exceeds/,
    );
    const unpaid = request("sale", {
      buyer: "Cancel me",
      lines: [{ item_id: item, quantity: 6, unit_usd: 1 }],
    });
    await save(unpaid);
    await save(
      request("cancel", { sale_id: unpaid.id, notes: "Order cancelled" }),
    );
    await save(
      request("sale", {
        buyer: "Restocked",
        lines: [{ item_id: item, quantity: 6, unit_usd: 1 }],
      }),
    );
    await assert.rejects(
      save(request("cancel", { sale_id: sale.id, notes: "Paid sale" })),
      /refund/,
    );
    await save(
      request("expense", { person: "1of1", usd: 100, notes: "Delivery" }),
    );
    assert.equal(
      (
        await db.query(
          "select transaction_id from ledger_entries group by transaction_id having sum(amount_cents)<>0",
        )
      ).rows.length,
      0,
    );
    // Paid unshipped order reduction: preserve the original cash as sale + liability.
    const order2 = uuid(),
      itemA = uuid(),
      itemB = uuid();
    await save({
      ...initial,
      id: uuid(),
      order_id: order2,
      items: [
        {
          name: "Synthetic packs",
          cad_unit: 1000,
          suggested_usd: 2000,
          original_usd: 650,
          id: itemA,
          quantity: 5,
        },
        {
          name: "Synthetic packs",
          cad_unit: 1000,
          suggested_usd: 2000,
          original_usd: 650,
          id: itemB,
          quantity: 5,
        },
      ],
    });
    const oldSale = uuid(),
      oldReceipt = uuid();
    await save({
      id: oldSale,
      order_id: order2,
      kind: "sale",
      date: "2026-01-01",
      buyer: "Credit customer",
      lines: [
        { item_id: itemA, quantity: 2, line_total: 22500 },
        { item_id: itemB, quantity: 3, line_total: 62500 },
      ],
    });
    await save({
      id: oldReceipt,
      order_id: order2,
      kind: "receipt",
      date: "2026-01-01",
      sale_id: oldSale,
      person: "dread",
      usd: 85000,
    });
    const creditRequest = {
      id: uuid(),
      sale_id: oldSale,
      expected_total: 85000,
      replacement_sale_id: uuid(),
      replacement_receipt_id: uuid(),
      lines: [{ item_id: itemB, quantity: 3, line_total: 62500 }],
    };
    const revise = (r: object) =>
      db.query("select public.dbz_revise_credit($1)", [r]);
    await login(michael);
    await assert.rejects(revise(creditRequest), /Admin/);
    await login(admin);
    const originalState = await payloads();
    await assert.rejects(
      revise({
        ...creditRequest,
        lines: [{ item_id: itemB, quantity: 6, line_total: 62500 }],
      }),
      /reductions/,
    );
    assert.deepEqual(await payloads(), originalState);
    await revise(creditRequest);
    const revised = await payloads();
    assert.deepEqual(revised.events.slice(0, -4), originalState.events);
    assert.equal(
      (
        await db.query<any>(
          "select amount,holder from dbz_customer_credits where id=$1",
          [creditRequest.id],
        )
      ).rows[0].amount,
      22500,
    );
    assert.equal(
      (
        await db.query<any>(
          "select amount,holder from dbz_customer_credits where id=$1",
          [creditRequest.id],
        )
      ).rows[0].holder,
      "dread",
    );
    const isolated = balances(
      revised.deals.filter((d) => d.id === order2),
      revised.events.filter((e) => e.dealId === order2),
    );
    assert.deepEqual(isolated, [{ from: "dread", to: "1of1", amount: 28250 }]);
    await revise(creditRequest);
    assert.deepEqual(await payloads(), revised);
    assert.equal(
      (
        await db.query<any>(
          "select shipped_on,total from dbz_sales where id=$1",
          [creditRequest.replacement_sale_id],
        )
      ).rows[0].shipped_on,
      null,
    );
    await assert.rejects(revise({ ...creditRequest, id: uuid() }));
    const before = (await db.query("select * from dbz_actions")).rows.length;
    const bad = request("sale", { buyer: "Empty", lines: [] });
    await assert.rejects(save(bad));
    assert.equal(
      (await db.query("select * from dbz_actions")).rows.length,
      before,
    );

    // USD inventory is final on acquisition, even when only partially funded.
    const usdOrder = uuid(),
      a = uuid(),
      b = uuid();
    const usdRequest = (kind: string, extra: object = {}) =>
      request(kind, { order_id: usdOrder, ...extra });
    const createUsd = usdRequest("create", {
      name: "Second pack order",
      source: "Supplier",
      supplier_currency: "USD",
      received_on: "2026-01-02",
      person: "dread",
      usd: 600,
      usd_total: 1003,
      rounding_usd: 3,
      items: [
        { id: a, name: "Series A", quantity: 4, original_usd: 200 },
        { id: b, name: "Series B", quantity: 2, original_usd: 100 },
      ],
    });
    await assert.rejects(save({ ...createUsd, rounding_usd: 0 }), /rounding/);
    await save(createUsd);
    await save(createUsd);
    const loadOrders = async () => {
      const read = async (table: string) =>
        (await db.query("select * from dbz_" + table)).rows;
      const tables = Object.fromEntries(
        await Promise.all(
          [
            "orders",
            "items",
            "payments",
            "sales",
            "lines",
            "receipts",
            "expenses",
            "customer_credits",
          ].map(async (t) => [t, await read(t)]),
        ),
      );
      return {
        ...tables,
        costs: (await db.query("select id,cost_cents from inventory_items"))
          .rows,
      } as DbzData;
    };
    const snapshot = await loadOrders();
    const usdSummary = dbzSummary(snapshot, usdOrder);
    assert.equal(usdSummary.supplierOwed, 403);
    assert.equal(usdSummary.provisional, false);
    assert.equal(usdSummary.basis, 1003);
    assert.equal(
      new Date(usdSummary.order.received_on!).toISOString().slice(0, 10),
      "2026-01-02",
    );
    assert.equal(usdSummary.items.find((i) => i.id === a)?.cost, 802);
    assert.equal(usdSummary.items.find((i) => i.id === b)?.cost, 201);
    assert.ok(usdSummary.items.every((i) => i.suggested_usd === null));
    const onlyUsd = async () => {
      const state = await payloads();
      return balances(
        state.deals.filter((d) => d.id === usdOrder),
        state.events.filter((e) => e.dealId === usdOrder),
      );
    };
    assert.deepEqual(await onlyUsd(), [
      { from: "1of1", to: "dread", amount: 300 },
    ]);
    await login(michael);
    await assert.rejects(
      save(usdRequest("supplier", { person: "1of1", usd: 403 })),
      /Admin/,
    );
    await assert.rejects(
      save(
        usdRequest("sale", {
          buyer: "Buyer",
          lines: [{ item_id: item, quantity: 1, unit_usd: 300 }],
        }),
      ),
    );
    const packSale = usdRequest("sale", {
      date: "2026-01-02",
      buyer: "Buyer",
      lines: [{ item_id: a, quantity: 1, unit_usd: 300 }],
    });
    await save(packSale);
    await save(
      usdRequest("receipt", {
        date: "2026-01-02",
        sale_id: packSale.id,
        person: "dread",
        usd: 180,
      }),
    );
    const partial = dbzSummary(await loadOrders(), usdOrder);
    assert.equal(partial.owed, 120);
    assert.equal(partial.profit, 99);
    assert.equal(partial.supplierOwed, 403);
    assert.deepEqual(await onlyUsd(), [
      { from: "1of1", to: "dread", amount: 210 },
    ]);
    await login(admin);
    await assert.rejects(
      save(usdRequest("supplier", { person: "1of1", usd: 404 })),
      /exceeds/,
    );
    await assert.rejects(
      save(usdRequest("supplier", { person: "dread", cad: 403, usd: 403 })),
      /USD payments only/,
    );
    await save(
      usdRequest("supplier", { date: "2026-01-03", person: "1of1", usd: 403 }),
    );
    await save(usdRequest("price", { item_id: b, usd: 220 }));
    const settled = await loadOrders(),
      final = dbzSummary(settled, usdOrder);
    assert.equal(final.supplierOwed, 0);
    assert.equal(final.profit, partial.profit);
    assert.equal(final.items.find((i) => i.id === b)?.suggested_usd, 220);
    assert.deepEqual(dbzSummary(settled, order), dbzSummary(snapshot, order));
    assert.deepEqual(await onlyUsd(), [
      { from: "1of1", to: "dread", amount: 8 },
    ]);
  } finally {
    await db.close();
  }
});
