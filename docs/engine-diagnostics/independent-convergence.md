# Convergence indépendante des goûts

**Décision C pour cette variante.** L’identité des films sources apporte une distinction absente de l’affinité agrégée, mais la règle testée n’améliore ni le renouvellement ni le contrôle comparatif des préférences. Les évaluations négatives admissibles sont insuffisantes pour conclure sur la capacité à éviter des films déplaisants. Le moteur de production reste en 1.9.0.

## Information apportée

Dans 1.9.0, les appréciations et favoris alimentent, pour chaque trait, une somme signée et un nombre de références. Le score applique une régularisation par ce nombre, des poids par famille, la rareté du trait, une atténuation des appuis positifs isolés et une normalisation liée au nombre de traits du candidat. Les mots-clés nombreux partagent un budget. Une contribution négative nette diminue l’affinité. La transformation finale en tanh borne l’affinité. Cette accumulation représente déjà une forme de convergence lorsque différents films soutiennent un même trait ou plusieurs traits.

L’agrégation ne garde pas l’identité des sources. À sommes et effectifs identiques, elle donne les mêmes contributions si un seul film soutient un réalisateur et un mot-clé, ou si chacun est soutenu par un film différent. Le test conserve cette identité pour distinguer ces deux configurations. Deux films et deux familles sont une condition vérifiable. Une indépendance sémantique ou statistique n’en découle pas.

## Règle expérimentale

- Sources positives avec appréciation normalisée supérieure à 0,65. Sources contraires avec appréciation inférieure à zéro. Favoris sans appréciation et refus explicites n’alimentent pas ce signal. Les refus continuent d’exclure les films et le profil 1.9.0 conserve ses propres règles dans les deux bras.
- Appuis exacts dans les familles réalisation, genre et mots-clés. Chaque lien vaut l’amplitude de l’appréciation multipliée par la fonction de rareté 1.9.0 calculée sur le catalogue. On conserve le meilleur trait par film source et famille. Le meilleur couple de sources et familles distinctes maximise son lien le plus faible. Ainsi, deux mots-clés ne peuvent pas former le couple et le meilleur lien ne suffit pas à le faire monter.
- La priorité est ce lien faible diminué du plus fort lien contraire. Elle est neutre sans couple. Ce contre-signal peut être fragile avec un seul film négatif.
- À chaque étape, le diagnostic réordonne les candidats dans la marge de score post-exposition déjà utilisée par la composition. La priorité sert uniquement à ordonner ce groupe. Aucun coefficient ne l’ajoute au score. Les seuils, la rotation, les pénalités d’exposition et de diversité, les limites de période et la fonction de composition restent communs. Un leader différent peut modifier la décision de composition et les choix suivants.

## Reproduction

```sh
npm run diagnose:selection -- --sqlite "/chemin/vers/after-dark.sqlite" \
  --output /private/tmp/after-dark-convergence --date 2026-11-29 --convergence
```

Le diagnostic lit une copie SQLite en lecture seule et ne sollicite pas TMDB. Choisir un dossier neuf en dehors du dépôt. Le JSON privé contient les six sélections par bras, les entrants et sortants, les sources signées et les mesures de variété. Les deux bras reçoivent à chaque tour le même historique, avancé par le bras de référence. Les répétitions mesurées dans la série expérimentale ne constituent donc pas une simulation de son historique autonome.

Le contrôle réservé prélève un tiers par strate d’appréciation avec un hachage fixe des identifiants. Les films réservés sortent intégralement de l’apprentissage. Leur statut vu et la protection d’exposition liée à la sauvegarde sont levés en mémoire pour les deux bras. Les expositions historiques, la rotation, les refus et les autres exclusions restent appliqués. Les métadonnées des films réservés restent dans les fréquences non supervisées du catalogue. Les paramètres ont été fixés avant de lire les résultats réservés.

Le rapport compare aussi, parmi les films réservés admissibles, les couples apprécié / moins apprécié dont les scores de base après exposition sont dans la marge. Il mesure si l’ordre local place le film apprécié devant l’autre. Cette mesure isolée décrit le signal de départage. Les rangs finaux du top 10 sont mesurés séparément avec la composition complète. Les paires peuvent partager des films et ne sont pas des observations indépendantes.

Sur le profil testé, certains liens de réalisateur complétés par un thème sont lisibles. D’autres liens reposent sur des mots-clés de période ou de contexte trop généraux malgré leur rareté. Ces inversions et le recul du renouvellement ne justifient pas de nouveau test utilisateur pour cette variante. Les chiffres, titres, contributions et résultats réservés restent dans le rapport local privé.
