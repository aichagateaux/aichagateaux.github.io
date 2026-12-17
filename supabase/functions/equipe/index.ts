// Gestion des comptes du personnel (réservée au gérant), et création du premier compte gérant.
import { createClient } from "npm:@supabase/supabase-js@2";

const DOMAINE = "equipe.aicha-gateaux.app"; // adresses internes, aucun e-mail n'est envoyé
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const rep = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const normId = (s: string) =>
  String(s || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9._-]/g, "");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return rep({ ok: true });
  if (req.method !== "POST") return rep({ erreur: "Méthode non permise" }, 405);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  let b: Record<string, any> = {};
  try { b = await req.json(); } catch { return rep({ erreur: "Requête invalide" }, 400); }

  const creerCompte = async (identifiant: string, mdp: string) => {
    const id = normId(identifiant);
    if (id.length < 2) throw new Error("Identifiant trop court (2 caractères minimum, lettres et chiffres).");
    if (String(mdp || "").length < 6) throw new Error("Le mot de passe doit contenir au moins 6 caractères.");
    const { data: pris } = await admin.from("personnel").select("id").eq("identifiant", id).maybeSingle();
    if (pris) throw new Error("Cet identifiant est déjà utilisé.");
    const { data, error } = await admin.auth.admin.createUser({ email: `${id}@${DOMAINE}`, password: mdp, email_confirm: true });
    if (error) throw new Error(error.message.includes("already") ? "Cet identifiant est déjà utilisé." : error.message);
    return { userId: data.user.id, identifiant: id };
  };

  try {
    // Première installation : création du compte gérant, une seule fois
    if (b.action === "init") {
      const { count } = await admin.from("personnel").select("id", { count: "exact", head: true })
        .eq("role", "gerant").eq("actif", true).not("user_id", "is", null);
      if (count) return rep({ erreur: "Le compte gérant existe déjà." }, 403);
      const { data: code } = await admin.from("config_privee").select("valeur").eq("cle", "code_installation").maybeSingle();
      if (code?.valeur && String(b.code || "").trim() !== code.valeur) return rep({ erreur: "Code d'installation incorrect." }, 403);
      const nom = String(b.nom || "").trim() || "Gérant";
      const c = await creerCompte(b.identifiant, b.motdepasse);
      const { error } = await admin.from("personnel").insert({ nom, tel: String(b.tel || ""), role: "gerant", user_id: c.userId, identifiant: c.identifiant });
      if (error) { await admin.auth.admin.deleteUser(c.userId); throw error; }
      return rep({ ok: true, identifiant: c.identifiant });
    }

    // Toutes les autres actions : gérant connecté uniquement
    const jeton = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = await admin.auth.getUser(jeton);
    if (!u?.user) return rep({ erreur: "Connexion requise" }, 401);
    const { data: moi } = await admin.from("personnel").select("id, role").eq("user_id", u.user.id).eq("actif", true).maybeSingle();
    if (moi?.role !== "gerant") return rep({ erreur: "Réservé au gérant" }, 403);

    if (b.action === "creer") {
      const nom = String(b.nom || "").trim();
      if (!nom) return rep({ erreur: "Le nom est obligatoire." }, 400);
      const role = ["reception", "livreur"].includes(b.role) ? b.role : "livreur";
      let compte: { userId: string; identifiant: string } | null = null;
      if (b.identifiant) compte = await creerCompte(b.identifiant, b.motdepasse);
      const { data, error } = await admin.from("personnel").insert({
        nom, tel: String(b.tel || "").trim(), role, user_id: compte?.userId ?? null, identifiant: compte?.identifiant ?? null,
      }).select().single();
      if (error) { if (compte) await admin.auth.admin.deleteUser(compte.userId); throw error; }
      return rep({ ok: true, personne: data });
    }

    const { data: p } = await admin.from("personnel").select("*").eq("id", b.personnel_id).maybeSingle();
    if (!p) return rep({ erreur: "Personne introuvable" }, 404);

    if (b.action === "motdepasse") {
      if (p.user_id) {
        if (String(b.motdepasse || "").length < 6) return rep({ erreur: "Le mot de passe doit contenir au moins 6 caractères." }, 400);
        const { error } = await admin.auth.admin.updateUserById(p.user_id, { password: b.motdepasse });
        if (error) throw error;
      } else {
        const c = await creerCompte(b.identifiant, b.motdepasse);
        const { error } = await admin.from("personnel").update({ user_id: c.userId, identifiant: c.identifiant }).eq("id", p.id);
        if (error) { await admin.auth.admin.deleteUser(c.userId); throw error; }
      }
      return rep({ ok: true });
    }

    if (b.action === "retirer") {
      if (p.id === moi.id) return rep({ erreur: "Vous ne pouvez pas retirer votre propre compte." }, 400);
      if (p.user_id) await admin.auth.admin.deleteUser(p.user_id);
      const { error } = await admin.from("personnel").update({ actif: false, user_id: null, identifiant: null }).eq("id", p.id);
      if (error) throw error;
      return rep({ ok: true });
    }

    return rep({ erreur: "Action inconnue" }, 400);
  } catch (e) {
    return rep({ erreur: (e as Error).message || "Erreur" }, 400);
  }
});
