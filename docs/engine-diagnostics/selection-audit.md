# Auditer les catégories de Sélection

L’audit compare les huit catégories sur une copie temporaire du même catalogue et du même profil. Il utilise le classement de Sélection en production, les mêmes exclusions et la même taille maximale de dix films. Les diagnostics consomment les traces de production, notamment les décisions éditoriales de Cultes et Pépites. Aucun accès réseau.

## Exécution locale

Depuis le dépôt, choisissez une date UTC de référence et un nouveau dossier privé hors du dépôt.

```sh
npm run diagnose:selection -- \
  --sqlite "$HOME/Library/Application Support/After Dark/after-dark.sqlite" \
  --date 2026-11-25 \
  --output "$HOME/after-dark-audit-2026-11-25"
```

La commande génère `selection-audit.md` et `selection-audit.json`. Ces fichiers contiennent des titres et des scores dérivés du profil. Gardez-les localement. Ils n’incluent ni les notes sources ni les secrets. La commande copie la base et son journal WAL, vérifie que la source n’a pas changé pendant la copie, puis ouvre la copie avec `PRAGMA query_only`. Si le contrôle détecte des écritures, quittez After Dark et réessayez. Les rapports existants sont protégés contre l’écrasement.

Les critères par défaut sont ceux d’une Sélection sans filtre. Pour tester des filtres communs aux huit catégories, fournissez `--criteria <fichier.json>`, avec par exemple `{"mood":"surprise","preferredCountries":["FR"],"requiredCountries":[],"preferredLanguages":["fr"],"requiredLanguages":[]}`. Les options `maxMinutes` et `avoid` sont acceptées. La catégorie est remplacée pour chaque simulation.

Pour comparer la politique éditoriale 1.5.0 à la production sur le même instantané, ajoutez `--editorial-production`. Ce mode écrit le rapport PR28 et l’audit Markdown de Sélection. Les variantes PR27 restent disponibles via `--editorial`. [Calibration et rejeu](editorial-calibration.md)

## Lecture du rapport

- La comparaison avec et sans les 30 dernières recommandations isole l’effet de rotation sur les mêmes entrées. La matrice indique le nombre de films communs à chaque paire de listes.
- L’admissibilité individuelle précède la limite d’exceptions de période et la diversification. Les exclusions peuvent se cumuler. Les statistiques de réputation et de popularité indiquent leur couverture.
- Pour moi est comparé à l’ancien appel de production `surprise` sur cet instantané, scores et étapes compris. La comparaison réutilise le moteur actuel comme prévu pour ce chemin de compatibilité.
- Cultes indique les films satisfaisant ses critères éditoriaux et le filtre général, puis écartés par une condition de période. Le volume de votes, la note et l’ancienneté constituent des indicateurs d’audience et d’appréciation. Pour évaluer le statut culturel des titres, une revue humaine est nécessaire.
- Pépites présente les candidats à un seul critère éditorial près et signale ceux qui échouent aussi au filtre général de pertinence. Le rang d’exposition est calculé avant rotation dans le vivier éligible renseigné. Une popularité inconnue reste visible comme donnée manquante.
- Les plans TMDB comparés proviennent de la même fonction que les requêtes en production. Pour Cultes et Pépites, les préférences souples de pays et de langue ne changent pas les requêtes. Seule une langue stricte unique est poussée à TMDB pour ces deux catégories. Le classement local applique ensuite les préférences et contraintes de production. Le plan seul ne mesure pas combien de films une acquisition différente aurait rapportés.

## Priorités d’évaluation

1. Recueillir d’abord des jugements d’intérêt à l’aveugle. Comparer en particulier l’intérêt pour les propositions de Cultes à celui pour Pour moi lorsque leurs affinités diffèrent. Ne retenir un ajustement de réputation qu’avec des retours favorables.
2. Examiner les listes courtes, les candidats proches des seuils de Pépites et les conflits de période. Distinguer manque de métadonnées, faible affinité et effet de rotation avant de modifier un seuil.
3. Évaluer le rappel de l’acquisition dans une expérience séparée si des filtres géographiques ou linguistiques laissent des viviers trop petits. Conserver les mêmes critères et séparer l’effet des nouveaux films de celui du classement.

Les résultats sur le profil réel sont générés localement. Les tests versionnés utilisent des films fictifs et couvrent la compatibilité, les exclusions, les effets de rotation, les plans d’acquisition et la lecture d’une base avec WAL.

## Départage expérimental à partir du profil éditorial

Le mode est réservé au diagnostic de Comédie et Pour moi. Il compare le catalogue local après acquisition, sans lancer de recherche ni créer de séance. Depuis la racine du projet :

```sh
npm run diagnose:selection -- --editorial-ranking \
  --sqlite "$HOME/Library/Application Support/After Dark/after-dark.sqlite" \
  --date 2026-11-29 \
  --output "$(mktemp -d)"
```

Le fichier `after-dark-editorial-profile-v1.json` est recherché à côté de SQLite, ou dans le dossier fourni via `--profile-directory`. `--criteria` accepte un fichier JSON contenant les critères de la séance. Avec le même instantané, le même fichier et la même date, le rapport est déterministe. Un profil absent donne deux classements identiques. Un profil invalide interrompt ce diagnostic. Les rapports privés Markdown et JSON sont écrits hors dépôt.

Les deux bras appliquent les exclusions JSON de PR51. Le signal expérimental utilise les favoris explicites et les notes JSON d’au moins 9 ou d’au plus 3. Une fourchette doit se trouver entièrement dans une de ces plages. Les références ambiguës, contradictoires, refusées ou déjà présentes dans les signaux SQLite sont ignorées. Un réalisateur exact, ou un mot-clé explicable associé à un genre commun, justifie un rapprochement. Chaque référence compte une fois. Les nuances libres, réactions mitigées et catégories de favoris ne deviennent pas des coefficients.

Après le choix de composition standard, l’expérience peut préférer un candidat déjà présent dans la liste comparable du moteur. L’écart absolu doit rester dans la tolérance de répétition de décennie existante. Le candidat doit avoir le même ensemble de pays et les mêmes classes de période que le choix standard. Les règles de diversité et d’exposition continuent à s’appliquer à chaque rang. Les choix antérieurs peuvent donc déplacer indirectement des propositions suivantes. Le rapport distingue ces effets des départages directs et rapporte la couverture des appuis vérifiables. Ce diagnostic ne mesure pas l’intérêt du spectateur.
