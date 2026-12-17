# Aicha Gâteaux, commandes et livraisons

Application web installable (PWA) pour gérer les commandes et les livraisons de la pâtisserie.

- **Adresse de l'application** : https://lassinataleb.github.io/aicha-gateaux/
- **Rôles** : gérant (accès à tout), réceptionniste (prend les commandes), livreur (voit ses livraisons et les valide).
- **Données** : Supabase (projet `aicha-gateaux`, région Paris). La sécurité est assurée par les règles de la base (Row Level Security) : un livreur ne voit que ses propres livraisons.
- **Notifications** : le livreur reçoit une notification quand une de ses commandes passe à « Prête ».

## Installer sur Android
1. Ouvrir l'adresse ci-dessus dans **Chrome**.
2. Menu ⋮ puis **Ajouter à l'écran d'accueil** (ou le bouton « Installer l'application »).

## Organisation du code
- `index.html`, `style.css`, `app.js` : l'application.
- `config.js` : adresse du serveur Supabase et clé publique.
- `sw.js`, `manifest.webmanifest`, `icons/` : installation, hors ligne et notifications.
- `vendor/supabase.js` : bibliothèque Supabase (v2) regroupée en un seul fichier.
- `supabase/migrations/` : structure de la base et règles d'accès.
- `supabase/functions/equipe` : création des comptes du personnel (gérant uniquement).
- `supabase/functions/notifier` : envoi des notifications aux livreurs.

Après une modification de l'application, changer `VERSION` dans `sw.js` pour que les téléphones prennent la nouvelle version.
