// Gestão da caução pelo admin (Stone / API Pagar.me v5).
// A pré-autorização é feita no checkout (stone-checkout) ou perto do envio (stone-caucao-agenda).
//
// Ações (POST JSON, só administradores):
//   { acao: "liberar",  caucao_id }                 -> cancela a pré-autorização (o limite volta para a cliente)
//   { acao: "capturar", caucao_id, valor, motivo }  -> cobra parte ou todo o valor autorizado (uma única vez)
//
// Segredo no Supabase: STONE_SECRET_KEY.
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { centavos, resumoCobranca, stone } from "../_shared/stone.ts";

const corsHeaders = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const secretKey = Deno.env.get("STONE_SECRET_KEY") ?? "";

function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } }); }

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  try {
    if (!supabaseUrl || !serviceRoleKey || !secretKey) return json({ error: "missing_server_configuration" }, 500);
    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "").trim();
    if (!token) return json({ error: "login_required" }, 401);
    const supabase = createClient(supabaseUrl, serviceRoleKey);
    const { data: authData, error: authError } = await supabase.auth.getUser(token);
    if (authError || !authData.user) return json({ error: "invalid_user" }, 401);
    const { data: admin } = await supabase.from("admin_users").select("auth_user_id").eq("auth_user_id", authData.user.id).maybeSingle();
    if (!admin) return json({ error: "admin_obrigatorio" }, 403);

    const body = await req.json();
    if (body.acao !== "liberar" && body.acao !== "capturar") return json({ error: "acao_invalida" }, 400);

    const { data: caucao } = await supabase.from("caucoes").select("id,pedido_id,status,valor,provider,provider_authorization_id").eq("id", body.caucao_id).single();
    if (!caucao || caucao.provider !== "stone" || !caucao.provider_authorization_id) return json({ error: "caucao_not_found" }, 404);
    if (caucao.status !== "autorizada") return json({ error: "caucao_nao_autorizada" }, 409);
    const agora = new Date().toISOString();

    if (body.acao === "liberar") {
      // Marca antes de cancelar na Stone: assim o webhook do cancelamento não confunde com vencimento.
      await supabase.from("caucoes").update({ status: "liberada", liberada_em: agora, updated_at: agora }).eq("id", caucao.id);
      const r = await stone(secretKey, `/charges/${caucao.provider_authorization_id}`, "DELETE", undefined, `liberar-${caucao.id}`);
      if (!r.ok) {
        console.error("Stone cancel error", r.status, r.data?.message);
        await supabase.from("caucoes").update({ status: "autorizada", liberada_em: null, updated_at: new Date().toISOString() }).eq("id", caucao.id);
        return json({ error: "stone_error" }, 502);
      }
      await supabase.from("caucoes").update({ raw_response: resumoCobranca(r.data, caucao.pedido_id) }).eq("id", caucao.id);
      return json({ caucao: "liberada" });
    }

    const valor = Number(body.valor);
    if (!Number.isFinite(valor) || valor <= 0 || valor > Number(caucao.valor)) return json({ error: "valor_invalido" }, 400);
    const r = await stone(secretKey, `/charges/${caucao.provider_authorization_id}/capture`, "POST", { amount: centavos(valor), code: `caucao-${caucao.id}` }, `capturar-${caucao.id}`);
    if (!r.ok) { console.error("Stone capture error", r.status, r.data?.message); return json({ error: "stone_error" }, 502); }
    await supabase.from("caucoes").update({ status: "capturada", valor_capturado: valor, capturada_em: agora, motivo_captura: String(body.motivo ?? "").slice(0, 500) || null, raw_response: resumoCobranca(r.data, caucao.pedido_id), updated_at: agora }).eq("id", caucao.id);
    return json({ caucao: "capturada", valor });
  } catch (error) {
    console.error(error);
    return json({ error: "unexpected_error" }, 500);
  }
});
