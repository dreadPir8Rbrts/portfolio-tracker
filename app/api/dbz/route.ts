import { supabase } from "@/lib/supabase";
import { checkOrigin, failure } from "@/lib/server-data";
async function client() {
  const db = await supabase();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) throw new Error("Sign in to continue");
  const { data: identity, error } = await db.rpc("my_identity");
  if (error || !identity?.person) throw new Error("Account not linked");
  return { db, identity };
}
export async function GET() {
  try {
    const { db, identity } = await client();
    const result: Record<string, unknown> = { identity };
    for (const table of [
      "orders",
      "items",
      "sales",
      "lines",
      "receipts",
      "payments",
      "expenses",
      "actions",
      "customer_credits",
    ]) {
      const rows = [];
      for (let start = 0; ; start += 500) {
        const { data, error } = await db
          .from("dbz_" + table)
          .select("*")
          .order("id")
          .range(start, start + 499);
        if (error) throw new Error(error.message);
        rows.push(...data);
        if (data.length < 500) break;
      }
      result[table] = rows;
    }
    const { data: inventory, error } = await db
      .from("inventory_items")
      .select("id,cost_cents")
      .in(
        "deal_id",
        (result.orders as { id: string }[]).map((o) => o.id),
      );
    if (error) throw new Error(error.message);
    result.costs = inventory;
    return Response.json(result);
  } catch (e) {
    return failure(e);
  }
}
export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const { db } = await client();
    const input = await request.json();
    if (JSON.stringify(input).length > 100000)
      throw new Error("Request too large");
    if (input.kind === "create")
      throw new Error("Initial orders require reviewed import");
    const { error } = await db.rpc("dbz_write", { input });
    if (error) throw new Error(error.message);
    return Response.json({ ok: true });
  } catch (e) {
    return failure(e);
  }
}
