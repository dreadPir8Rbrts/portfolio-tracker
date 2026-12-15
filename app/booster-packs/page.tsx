import { supabase } from "@/lib/supabase";
import { redirect } from "next/navigation";
import DbzPanel from "@/components/dbz";
export const dynamic = "force-dynamic";
export default async function Page() {
  const db = await supabase();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/login");
  return (
    <main style={{ maxWidth: 1400, margin: "0 auto", padding: 24 }}>
      <a href="/">← Ninjadex Ledger</a>
      <DbzPanel />
    </main>
  );
}
