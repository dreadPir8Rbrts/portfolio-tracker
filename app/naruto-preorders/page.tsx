import { supabase } from "@/lib/supabase";
import { redirect } from "next/navigation";
import Preorders from "@/components/naruto-preorders";
export const dynamic = "force-dynamic";
export const metadata = { title: "2027 Naruto TCG Cases · Ninjadex Ledger" };
export default async function Page() {
  const db = await supabase();
  if (!(await db.auth.getUser()).data.user) redirect("/login");
  const { data } = await db.rpc("my_identity");
  if (!["dread", "1of1"].includes(data?.person)) redirect("/");
  return <Preorders viewer={data.person} />;
}
