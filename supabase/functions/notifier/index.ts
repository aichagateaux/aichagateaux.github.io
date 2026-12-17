// Envoie une notification push au livreur quand sa commande est prête.
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const rep = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return rep({ ok: true });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  try {
    const jeton = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = await admin.auth.getUser(jeton);
    if (!u?.user) return rep({ erreur: "Connexion requise" }, 401);
    const { data: moi } = await admin.from("personnel").select("id, role").eq("user_id", u.user.id).eq("actif", true).maybeSingle();
    if (!moi || !["gerant", "reception"].includes(moi.role)) return rep({ erreur: "Non autorisé" }, 403);

    const { commande_id, test } = await req.json();
    let destinataire: string | null = null;
    let charge: Record<string, unknown>;
    if (test) {
      // Test envoyé par le gérant vers un membre du personnel
      const { data: p } = await admin.from("personnel").select("user_id, nom").eq("id", test).maybeSingle();
      destinataire = p?.user_id ?? null;
      charge = { title: "Aicha Gâteaux", body: "Test : les notifications fonctionnent sur ce téléphone.", url: "./" };
    } else {
      const { data: c } = await admin.from("commandes").select("*").eq("id", commande_id).maybeSingle();
      if (!c || c.statut !== "prete" || !c.livreur || c.mode === "retrait") return rep({ ok: true, envoye: 0 });
      const { data: p } = await admin.from("personnel").select("user_id").eq("id", c.livreur).maybeSingle();
      destinataire = p?.user_id ?? null;
      const heure = c.heure ? ` à ${c.heure}` : "";
      charge = {
        title: "Livraison prête",
        body: `${c.client} : ${c.qte} × ${c.gateau}${heure}. ${c.adresse || ""}`.trim(),
        url: "./?vue=mes",
        tag: "cmd-" + c.id,
      };
    }
    if (!destinataire) return rep({ ok: true, envoye: 0, raison: "pas de compte" });

    const { data: cfg } = await admin.from("config_privee").select("cle, valeur");
    const k = Object.fromEntries((cfg || []).map((r) => [r.cle, r.valeur]));
    if (!k.vapid_public || !k.vapid_private) return rep({ erreur: "Notifications non configurées" }, 500);
    webpush.setVapidDetails(k.vapid_subject || "mailto:contact@example.com", k.vapid_public, k.vapid_private);

    const { data: abos } = await admin.from("push_abonnements").select("*").eq("user_id", destinataire);
    let envoye = 0;
    for (const a of abos || []) {
      try {
        await webpush.sendNotification({ endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } }, JSON.stringify(charge), { TTL: 3600, urgency: "high" });
        envoye++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await admin.from("push_abonnements").delete().eq("endpoint", a.endpoint);
      }
    }
    return rep({ ok: true, envoye });
  } catch (e) {
    return rep({ erreur: (e as Error).message || "Erreur" }, 400);
  }
});
