-- Aicha Gâteaux : schéma de la base (commandes, catalogue, personnel, notifications)

create extension if not exists pgcrypto;

-- Personnel : gérant, réceptionnistes et livreurs.
-- user_id est vide pour une personne qui n'a pas de compte (ex. livreur sans smartphone).
create table if not exists public.personnel (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users(id) on delete set null,
  nom text not null,
  tel text not null default '',
  identifiant text unique,
  role text not null check (role in ('gerant','reception','livreur')),
  actif boolean not null default true,
  cree timestamptz not null default now()
);

create table if not exists public.catalogue (
  id uuid primary key default gen_random_uuid(),
  nom text not null,
  prix integer not null default 0 check (prix >= 0),
  variable boolean not null default false,
  dispo boolean not null default true,
  cree timestamptz not null default now()
);

create table if not exists public.commandes (
  id uuid primary key default gen_random_uuid(),
  client text not null,
  tel text not null default '',
  gateau text not null,
  qte integer not null default 1 check (qte > 0),
  prix integer not null default 0 check (prix >= 0),
  acompte integer not null default 0 check (acompte >= 0),
  frais integer not null default 0 check (frais >= 0),
  date date not null,
  heure text not null default '',
  mode text not null default 'livraison' check (mode in ('livraison','retrait')),
  adresse text not null default '',
  notes text not null default '',
  livreur uuid references public.personnel(id) on delete set null,
  statut text not null default 'recue' check (statut in ('recue','prep','prete','livree','payee')),
  livre_at timestamptz,
  livre_par uuid references public.personnel(id) on delete set null,
  position jsonb,
  cree_par uuid references public.personnel(id) on delete set null,
  cree timestamptz not null default now(),
  maj timestamptz not null default now()
);
create index if not exists commandes_date_idx on public.commandes(date);
create index if not exists commandes_livreur_idx on public.commandes(livreur);
create index if not exists commandes_livre_par_idx on public.commandes(livre_par);
create index if not exists commandes_cree_par_idx on public.commandes(cree_par);

-- Abonnements aux notifications push (un par téléphone)
create table if not exists public.push_abonnements (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  cree timestamptz not null default now()
);

create index if not exists push_user_idx on public.push_abonnements(user_id);

-- Réglages privés (clé privée des notifications) : lisibles par le serveur seulement
create table if not exists public.config_privee (
  cle text primary key,
  valeur text not null
);

-- Réglages publics (clé publique des notifications)
create table if not exists public.config_publique (
  cle text primary key,
  valeur text not null
);

-- Fonctions d'aide : qui suis-je ?
create or replace function public.mon_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.personnel where user_id = auth.uid() and actif limit 1
$$;

create or replace function public.mon_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.personnel where user_id = auth.uid() and actif limit 1
$$;

-- Vrai si le compte gérant existe déjà (écran de première installation)
create or replace function public.installation_faite() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.personnel where role = 'gerant' and actif and user_id is not null)
$$;

-- Mise à jour automatique de "maj"
create or replace function public.touch_maj() returns trigger
language plpgsql set search_path = public as $$ begin new.maj = now(); return new; end $$;
drop trigger if exists commandes_maj on public.commandes;
create trigger commandes_maj before update on public.commandes
for each row execute function public.touch_maj();

-- Le livreur valide sa livraison (il ne peut rien modifier d'autre)
create or replace function public.livreur_valider(p_id uuid, p_statut text, p_position jsonb default null)
returns void language plpgsql security definer set search_path = public as $$
declare moi uuid := public.mon_id();
begin
  if moi is null or public.mon_role() <> 'livreur' then raise exception 'non autorisé'; end if;
  if p_statut not in ('livree','payee') then raise exception 'statut invalide'; end if;
  update public.commandes
     set statut = p_statut,
         livre_at = coalesce(livre_at, now()),
         livre_par = coalesce(livre_par, moi),
         position = coalesce(p_position, position)
   where id = p_id and livreur = moi;
  if not found then raise exception 'commande introuvable'; end if;
end $$;

-- Droits d'accès (Row Level Security)
alter table public.personnel enable row level security;
alter table public.catalogue enable row level security;
alter table public.commandes enable row level security;
alter table public.push_abonnements enable row level security;
alter table public.config_privee enable row level security;
alter table public.config_publique enable row level security;

drop policy if exists personnel_lire on public.personnel;
create policy personnel_lire on public.personnel for select to authenticated
  using ((select public.mon_role()) is not null);
drop policy if exists personnel_gerant on public.personnel;
create policy personnel_gerant on public.personnel for update to authenticated
  using ((select public.mon_role()) = 'gerant') with check ((select public.mon_role()) = 'gerant');

drop policy if exists catalogue_lire on public.catalogue;
create policy catalogue_lire on public.catalogue for select to authenticated
  using ((select public.mon_role()) is not null);
drop policy if exists catalogue_ajout on public.catalogue;
create policy catalogue_ajout on public.catalogue for insert to authenticated
  with check ((select public.mon_role()) = 'gerant');
drop policy if exists catalogue_modif on public.catalogue;
create policy catalogue_modif on public.catalogue for update to authenticated
  using ((select public.mon_role()) = 'gerant') with check ((select public.mon_role()) = 'gerant');
drop policy if exists catalogue_suppr on public.catalogue;
create policy catalogue_suppr on public.catalogue for delete to authenticated
  using ((select public.mon_role()) = 'gerant');

drop policy if exists commandes_lire on public.commandes;
create policy commandes_lire on public.commandes for select to authenticated
  using ((select public.mon_role()) in ('gerant','reception')
         or ((select public.mon_role()) = 'livreur' and livreur = (select public.mon_id())));
drop policy if exists commandes_ajout on public.commandes;
create policy commandes_ajout on public.commandes for insert to authenticated
  with check ((select public.mon_role()) in ('gerant','reception'));
drop policy if exists commandes_modif on public.commandes;
create policy commandes_modif on public.commandes for update to authenticated
  using ((select public.mon_role()) in ('gerant','reception'))
  with check ((select public.mon_role()) in ('gerant','reception'));
drop policy if exists commandes_suppr on public.commandes;
create policy commandes_suppr on public.commandes for delete to authenticated
  using ((select public.mon_role()) = 'gerant');

drop policy if exists push_moi on public.push_abonnements;
create policy push_moi on public.push_abonnements for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists config_publique_lire on public.config_publique;
create policy config_publique_lire on public.config_publique for select to anon, authenticated
  using (true);
-- config_privee : aucune règle, donc illisible sauf par le serveur.

-- Privilèges de l'API
revoke all on public.personnel, public.catalogue, public.commandes, public.push_abonnements, public.config_privee from anon;
grant select, update on public.personnel to authenticated;
grant select, insert, update, delete on public.catalogue, public.commandes, public.push_abonnements to authenticated;
grant select on public.config_publique to anon, authenticated;
revoke all on public.config_privee from authenticated;
revoke execute on function public.livreur_valider(uuid, text, jsonb) from anon, public;
grant execute on function public.livreur_valider(uuid, text, jsonb) to authenticated;
grant execute on function public.installation_faite() to anon, authenticated;
grant execute on function public.mon_role(), public.mon_id() to authenticated;

-- Mises à jour en direct
do $$ begin
  begin alter publication supabase_realtime add table public.commandes; exception when others then null; end;
  begin alter publication supabase_realtime add table public.personnel; exception when others then null; end;
  begin alter publication supabase_realtime add table public.catalogue; exception when others then null; end;
end $$;

-- Réglages à insérer à la main (jamais dans le dépôt) :
-- config_privee : vapid_public, vapid_private, vapid_subject, code_installation
-- config_publique : vapid_public
