# Validation éditoriale

```sh
npm run diagnose:selection -- \
  --sqlite "$HOME/Library/Application Support/After Dark/after-dark.sqlite" \
  --output /private/tmp/after-dark-pr41 \
  --date 2026-11-29 --editorial-validation
```

Utiliser un dossier neuf hors du dépôt. Pour reproduire un résultat à l’identique, réutiliser le même instantané SQLite. La date identifie le rapport et ne fige pas la base. La commande lit une copie de la base en mode `query_only` et effectue zéro requête réseau.

## Échantillon et vérification

- Tirer jusqu’à 80 films en alternant quatre strates. Les signaux d’évaluation existants, sans favoris ni envies de revoir, déterminent les strates appréciée (> 0,65), mitigée (0 à 0,65) et négative (< 0). La quatrième regroupe des films sans évaluation ni visionnage connu, hors refus explicites. Le statut local ne peut pas certifier qu’un spectateur n’a jamais vu le film.
- À chaque tour, privilégier les valeurs sous-représentées sur quatre axes de poids égal. Une coproduction ou un film multigenre répartit son poids sur ses valeurs connues. La popularité est répartie en trois bandes calculées à partir des valeurs disponibles dans le catalogue. Les absences sont conservées dans une classe distincte. Le hachage fixe de l’identifiant départage les égalités.
- Réserver un film sur trois dans chaque strate. Les petits groupes peuvent être épuisés avant 80 films. L’échantillon sert à examiner des cas variés. Ses proportions ne sont pas des estimations représentatives du catalogue.
- Examiner `fiches-sans-votes.json` séparément. L’annotateur y trouve les sources locales, sans appréciations ni affectation aux lots. Les indices hérités de PR40 sont de confiance moyenne et désignent des mentions explicites. Un même mot-clé reproduit dans deux champs reste une seule preuve. Un synopsis peut établir la prémisse. Des genres multiples ne démontrent pas un mélange formel. Sans source explicite, les dimensions de tonalité, d’atmosphère et de mise en scène restent inconnues.
- Pour un contrôle manuel, consigner le passage ou le dispositif observé, le lien vers la source et le degré de confiance avant de consulter les données des lots. Une source décrivant précisément un procédé permet de vérifier ce procédé. Elle ne permet pas de déclarer tout le film « expérimental ». Consigner les désaccords et garder les absences inconnues.

## Résultats et décision

L’exécution locale a produit 80 fiches. 14 présentaient au moins un indice et 59 avaient un synopsis. Les 2 films négatifs du lot réservé n’avaient ni indice ni synopsis. La disponibilité de la réputation TMDB n’est qu’un indicateur partiel de couverture. Dans ce lot, 2/24 fiches avec réputation portaient un indice, contre 12/56 sans réputation. Il serait imprudent d’écarter les fiches sans réputation d’une prochaine validation.

La lecture manuelle de quelques sources publiques a confirmé qu’une description concrète de la forme peut apporter de l’information au-delà des genres et des mots-clés. Par exemple, des adresses à la caméra et des décors expressionnistes peints distinguent deux œuvres qui partagent des genres sombres. Ces observations sont ponctuelles et leur reproductibilité entre annotateurs n’a pas été mesurée.

1. **Information nouvelle.** Oui dans les sources qui décrivent des procédés précis. Les mots-clés extraits des fiches locales sont déjà disponibles pour le moteur.
2. **Rapprochements.** Les exemples vérifiés distinguent des expériences que les genres rapprochent. Le bénéfice sur les préférences réservées reste indéterminé.
3. **Extension.** Les données locales et les contre-exemples réservés sont insuffisants pour justifier un prototype de classement ou un enrichissement massif.
4. **Étape minimale.** Faire annoter indépendamment un petit lot de paires de mêmes genres, en ciblant deux procédés observables, avec des contre-exemples documentés. Mesurer l’accord avant de joindre les appréciations et de comparer à 1.9.0.
