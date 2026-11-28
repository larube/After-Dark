# Renouvellement de Sélection

Sélection compte les propositions passées dans `recommendation_history`. Le compteur est commun aux catégories, et la fenêtre récente de 30 propositions continue de s’appliquer. Une présentation enregistrée n’implique pas que la carte a été lue, ni que l’utilisateur a refusé le film. Une intention « À voir un jour » ou « Peut-être ce soir », ou une séance active, écarte le coût d’exposition. L’annulation d’une intention rend de nouveau applicable l’historique existant. « Pas ce soir » reste transitoire. Les films vus, refusés ou bloqués restent soumis aux exclusions habituelles. Une demande explicite de revoir les propositions récentes retrouve la politique antérieure.

## Arbitrage

Une exposition sans intérêt explicite coûte 0,175 point dans le classement final, deux coûtent 0,350 et trois ou plus 0,525. Le plafond s’appuie sur la pénalité de répétition de décennie déjà en place (0,35), avec un multiplicateur de 1,5 retenu après comparaison. Le coût laisse intacts l’affinité, l’admissibilité et le score de base. Après diversification de la liste, le film choisi ne peut pas être à plus de 0,525 point du meilleur score de l’étape avant renouvellement. Les règles temporelles et géographiques continuent à départager les candidats dans cette marge globale. L’acquisition TMDB, le Laboratoire et SQLite conservent leur fonctionnement. La nouvelle politique utilise le numéro de moteur 1.9.0.

## Comparatif hors ligne

Même instantané de 1 565 films et 165 sources de signaux, même historique initial, dix séances successives par bras. Chaque bras avance son propre historique. Réapparition désigne un film proposé plus tôt dans le bras. Inédit tient compte de tout l’historique de la base de départ.

| Catégorie | Titres distincts | Réapparitions | Inédits | Sélections incomplètes | Affinité moyenne | Score de base moyen |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Pour moi | 41 → 50 | 59 → 50 | 0 → 8 | 0 → 0 | 1,570 → 1,508 | 2,497 → 2,441 |
| Pépites | 39 → 39 | 54 → 54 | 6 → 6 | 7 → 7 | 1,167 → 1,161 | 2,523 → 2,517 |
| Horreur | 15 → 15 | 0 → 0 | 0 → 0 | 9 → 9 | 1,117 → 1,117 | 1,788 → 1,788 |

Avec un plafond de 0,35, Pour moi atteint 44 titres distincts et 3 inédits, avec une affinité moyenne de 1,561. À 0,70, le résultat est de 60 titres distincts et 19 inédits, avec une affinité moyenne de 1,412. Le réglage intermédiaire améliore le volume avec un recul d’affinité plus faible. L’écart moyen au meilleur score restant à chaque étape est de 0,107 après modification, contre 0,021 auparavant. L’écart maximal observé est de 0,510. Les huit inédits ont une affinité moyenne de 0,810 et un score moyen de 1,706, inférieurs aux moyennes de l’ensemble des propositions. Certains sont donc des paris plus faibles. L’amélioration subjective reste à vérifier. Les catégories étroites sont limitées par le vivier, que cette politique ne modifie pas.

## Reproduction

```sh
npm run diagnose:selection -- --sqlite "<base>" --output "/tmp/after-dark-renewal" \
  --date 2026-11-28 --renewal
```

Avec `--criteria <fichier-json>`, le comparatif utilise la catégorie et les contraintes fournies. Les rapports Markdown et JSON détaillent les entrants, les sortants, les rangs et les affinités. Ils sont générés hors du dépôt, à partir d’une copie en lecture seule. Les relectures de séances 1.9.0 utilisent uniquement les expositions antérieures à la séance. Les intentions à leur date passée ne sont pas historisées, donc un changement d’intention depuis la capture peut modifier le résultat du rejeu.
