# Néon Studio

Site de génération de chansons sur mesure (Ouagadougou), prêt à être branché à plusieurs moteurs.

## Structure

- `index.html` — le site complet, autonome (styles, animations, formulaire).
- `demo/` — deux extraits audio pour la section « Écouter ».
- `worker/` — passerelle Cloudflare Worker, multi-moteurs.

## Brancher un moteur

Le site n'appelle jamais un moteur directement : il appelle le Worker, qui choisit le moteur.
Dans `index.html`, renseigner l'adresse du Worker :

```js
const CONFIG = { apiBase: "https://neon-studio.<compte>.workers.dev", ... }
```

Sans `apiBase`, le formulaire bascule proprement sur WhatsApp : le site est utilisable immédiatement.

### Moteurs pris en charge

| Moteur | Variable d'environnement | Remarque |
|---|---|---|
| ACE-Step 1.5 (auto-hébergé) | `ACESTEP_URL`, `ACESTEP_TOKEN` | licence MIT, illimité selon la machine |
| Treblo / Melodia | `TREBLO_API_KEY` | 100 crédits par chanson, revente autorisée |
| MusicGPT | `MUSICGPT_API_KEY` | API officielle, paiement à la chanson |
| deAPI | `DEAPI_API_KEY` | ACE-Step et MiniMax Music 3 |

Ajouter un moteur = une fonction `startXxx` et une entrée dans `ENGINES`.

## Déployer

```bash
npm i -g wrangler
wrangler kv namespace create KV          # recopier l'id dans wrangler.toml
wrangler secret put TREBLO_API_KEY       # idem pour les autres
wrangler deploy
```

Les clés ne sont jamais dans le HTML ni dans le dépôt.

## Tarifs affichés

200 F / 2 chansons · 500 F / 10 chansons · 1 000 F / jour (usage raisonnable).
Aucun prix n'est calculé automatiquement : ils sont écrits dans le HTML.
