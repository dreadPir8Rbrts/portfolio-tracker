import { supabase } from "@/lib/supabase";
import { checkOrigin } from "@/lib/request-origin";
async function handle(request: Request) {
  const fail = (error: string, status: number) =>
    Response.json({ error }, { status });
  const writing = request.method === "POST";
  if (writing)
    try {
      checkOrigin(request);
    } catch {
      return fail("Invalid origin", 403);
    }
  const db = await supabase();
  if (!(await db.auth.getUser()).data.user)
    return fail("Sign in to continue", 401);
  const { data: identity } = await db.rpc("my_identity");
  if (!["dread", "1of1"].includes(identity?.person))
    return fail("Access denied", 403);
  if (writing) {
    const input = await request.json().catch(() => null);
    if (!input || JSON.stringify(input).length > 16000)
      return fail("Invalid preorder request", 400);
    const { error } = await db.rpc("naruto_preorder_write", { input });
    if (error)
      return fail(
        error.code === "P0001"
          ? error.message
          : "Could not save. Check all fields and try again.",
        400,
      );
    return Response.json({ ok: true });
  }
  const { data, error } = await db.rpc("naruto_preorder_read");
  if (error || !data) return fail("Could not load preorders", 500);
  return Response.json(data, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
export { handle as GET, handle as POST };
