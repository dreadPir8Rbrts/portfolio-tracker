import { readData, failure, checkOrigin } from "@/lib/server-data";
import { loanRequestSchema } from "@/lib/loans";
export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const { db, data } = await readData();
    if (!data.admin) throw new Error("Admin access required");
    const input = loanRequestSchema.parse(await request.json());
    const { error } = await db.rpc("record_loan_movement", {
      loan_data: input.loan,
      movement: input.movement,
      expected_count: data.events.length,
    });
    if (error) throw new Error(error.message);
    return Response.json({ ok: true });
  } catch (e) {
    return failure(e);
  }
}
