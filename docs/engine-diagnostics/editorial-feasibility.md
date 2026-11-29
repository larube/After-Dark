# PR40 — Faisabilité d’un descriptif éditorial

## Décision

**Données insuffisantes pour tester un signal de classement.** Sur l’instantané local du 29 novembre 2026, 144 fiches sur 1 650 portent au moins un des cinq indices explicites retenus. Le signal serait disponible pour 31 des 330 candidats « Pour moi » admissibles après rotation, dont 10 des 200 jamais présentés. Il couvrirait 3 des 10 propositions de référence. Cette asymétrie pourrait favoriser les fiches enrichies, indépendamment de la qualité des films.

| Ce qu’on cherche | Preuve disponible | Limite |
| --- | --- | --- |
| Prémisse, réalisation, pays, genre déclaré | 1 213 synopsis, 1 571 crédits de réalisation, 1 553 pays renseignés et 1 581 fiches avec genres | Seuls 921 synopsis atteignent 120 caractères. La longueur ne garantit pas une description pertinente. |
| Humour noir, satire, sous-genre psychologique, motifs surréalistes | Respectivement 48, 37, 49 et 40 fiches avec un mot-clé explicitement correspondant | Une mention indique une dimension possible. Une absence laisse la dimension inconnue. |
| Narration non linéaire | 1 fiche avec une mention exacte | Insuffisant pour distinguer systématiquement les structures narratives. |
| Rythme, mise en scène, atmosphère vécue | Pas de champ structuré fiable | Un synopsis peut décrire une situation inquiétante sans établir une mise en scène oppressante. |

L’inspection ponctuelle a montré qu’une fiche peut cumuler des indices cohérents sur plusieurs dimensions. À l’inverse, une fiche peut indiquer un sous-genre psychologique tout en laissant sa construction narrative entièrement non renseignée. Un mot-clé d’humour noir peut aussi qualifier un aspect secondaire d’un film, comme dans une œuvre familiale. La calibration emploie ces mentions comme indices de confiance moyenne et préserve leur provenance. Un champ normalisé et son miroir TMDB ne sont pas deux confirmations.

## Contrôle réservé

Séparation déterministe par identifiant, environ un tiers par strate. Les notes ou appréciations reconnues définissent les strates indépendamment des favoris. Les films réservés ne participent pas aux signaux d’apprentissage du rejeu 1.9.0. Leur statut vu est levé uniquement pour ce contrôle en mémoire. L’historique, les filtres, les refus persistants, les franchises et la rotation sont conservés.

| Strate | Calibration, avec indice / total | Évaluation, avec indice / total |
| --- | ---: | ---: |
| Appréciés | 16 / 60 | 8 / 30 |
| Mitigés | 12 / 37 | 4 / 19 |
| Signaux négatifs | 0 / 4 | 0 / 2 |

Deux des 29 refus persistants portent un indice. Ces refus s’appliquent comme exclusions et ne prouvent pas que le film a été vu et jugé. Une comparaison de classement éditorial ne permettrait pas ici de distinguer un mauvais rapprochement d’un manque de métadonnées. Le diagnostic reproduit le moteur actuel sur le catalogue et sur le lot réservé; aucun score éditorial ni mesure de gain n’est calculé.

Si la piste est reprise, établir un petit lot d’annotations vérifiées, avec des exemples de plusieurs cinématographies et époques. Séparer l’annotation des notes du profil et chercher des contre-exemples négatifs pour chaque dimension retenue. Tester la concordance des annotations avant de construire le moindre signal de classement. Le moteur 1.9.0 reste la référence.

## Reproduire

```sh
npm run diagnose:selection -- \
  --sqlite "$HOME/Library/Application Support/After Dark/after-dark.sqlite" \
  --output /tmp/after-dark-editorial-feasibility --date 2026-11-29 --editorial-feasibility
```

Le diagnostic utilise la copie locale en lecture seule et accepte `--criteria <fichier-json>`. Les rapports Markdown et JSON contenant les exemples et le détail du lot réservé restent hors Git. Aucun enrichissement réseau ou questionnaire n’est nécessaire.
