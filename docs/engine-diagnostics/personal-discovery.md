# PR39 — Découverte personnalisée

## Fondations

L’instantané du 28 novembre 2026 contient 1 615 films et 165 sources de signaux. Parmi les 138 signaux nets positifs, 129 films ont un réalisateur nommé et un ID de film. Aucun n’a d’ID réalisateur; un seul ID figure parmi tous les films sources. Seuls 26 films sources disposent d’identifiants de mots-clés, dont 18 parmi les signaux positifs. L’acquisition en extrait 23 thèmes et aucun réalisateur exploitable. Les six signaux nets négatifs sont conservés. Les noms de réalisateurs servent déjà au scoring, tandis que le ciblage TMDB exige des identifiants. Le client actuel demande le générique avec les détails du film et stocke les IDs séparément des noms. [Détails TMDB](https://developer.themoviedb.org/reference/movie-details) · [Append to Response](https://developer.themoviedb.org/docs/append-to-response)

## Deux contrastes indépendants

- **A, affinité à catalogue figé.** Les contributions positives liées au format ou à l’adaptation sont multipliées par 0,25. Un mot-clé présent dans au moins 5 % du catalogue ou appuyé par moins de deux signaux non négatifs est multiplié par 0,50, ou 0,75 en présence d’un réalisateur à contribution nette positive. Les autres traits et les contributions négatives gardent la formule de production. La variante utilise les mêmes seuils d’admissibilité et peut donc réduire le vivier. Elle utilise la même rotation et la même composition 1.9.0.
- **B, acquisition avec scoring de production.** Le diagnostic réserve jusqu’à deux détails par séance à des films positivement évalués dont le réalisateur nommé apparaît au moins deux fois parmi les signaux positifs. La fiche distante doit correspondre à l’ID de film, au titre, à l’année et au seul réalisateur identifié. Les confirmations sont conservées uniquement en mémoire et le plan réutilise les conditions de soutien existantes. Les flux ciblés passent après le premier flux général, et une autre page générale alterne. Les détails restants sont utilisés pour hydrater les résultats. Les inscriptions SQLite ne concernent que les copies isolées. Les résultats `with_crew` doivent encore être confirmés par le générique de chaque candidat. [TMDB Discover](https://developer.themoviedb.org/reference/discover-movie)

La référence est rejouée une fois par condition. La paire A part du même catalogue figé. La paire B part du même instantané et du même historique, avec un plafond commun de quatre pages Discover et dix-huit détails par séance. Les vérifications de crédits consomment une partie du plafond de B. Le comparatif indique les appels réellement consommés. La référence Horreur utilise le réglage d’acquisition expérimental local lorsqu’il est activé. Les bras évoluent indépendamment après le premier tour. L’affinité et le score comparés sont calculés avec la formule de production sur le catalogue du bras; l’IDF peut donc évoluer avec l’acquisition. Les proxies d’univers (genres, pays, décennies et mots-clés explicites) servent à décrire les listes. Aucun n’entre dans le moteur.

## Résultat exploratoire

Quatre tours par catégorie sur le profil local, avec une campagne TMDB réelle et l’acquisition profile activée pour la référence Horreur.

| Contraste | Pour moi | Pépites | Horreur |
| --- | --- | --- | --- |
| A face à la référence fixe | 40 → 40 propositions; 7 → 4 inédits historiques | 40 → 32; une liste incomplète | 15 → 13 |
| B face à la référence réseau | 40 → 40; 7 inédits dans les deux bras | 40 → 40; 6 → 7 inédits | 26 → 30; 10 → 14 inédits |

B vérifie huit crédits et rend exploitable une source réalisatrice par catégorie pendant cette campagne. En Horreur, les deux bras consomment seize pages, pour 47 contre 72 détails. La référence et B acquièrent respectivement 10 et 14 nouveaux films admissibles. En Pour moi, le gain de vivier de B ne se traduit pas par plus de titres historiquement inédits. Les effets du plan, de la restauration et du coût consommé ne peuvent pas être séparés par ces deux seuls bras. La campagne courte ne mesure pas le retour des films après la fenêtre récente. Les résultats et latences de TMDB peuvent évoluer.

Aucune variante n’est activée. Le coût d’A sur Pépites et Horreur demande d’isoler le classement de l’effet sur les seuils avant un nouvel essai. B mérite un second test en Horreur à coût réalisé plus proche si les films supplémentaires suscitent de l’intérêt. Le verdict qualitatif reste indéterminé tant que le questionnaire n’est pas rempli.

## Reproduire localement

```sh
npm run diagnose:personal-discovery -- \
  --sqlite "$HOME/Library/Application Support/After Dark/after-dark.sqlite" \
  --output /tmp/after-dark-experience-pr39 --date 2026-11-28 --sessions 4 --network
```

Omettre `--network` pour le contraste à catalogue figé. `--data` permet d’indiquer séparément le dossier de configuration locale et d’affiches. `--criteria` accepte les filtres au format JSON, `--categories` la liste des catégories et `--seed` la graine du questionnaire. La comparaison utilise une copie privée de SQLite et de son WAL; elle ne consulte aucun autre fournisseur. `comparatif.md` et `comparatif.json` révèlent les variantes et se lisent après le vote.

Ouvrir `questionnaire.html` dans le navigateur. Les titres exclusifs sont tirés de façon reproductible, jusqu’à trois par côté et par contraste, en supprimant les doublons. L’ordre est mélangé. L’affiche vient du cache local lorsqu’elle existe. La page contient uniquement la présentation et les choix de réponse. Le manifeste des bras reste dans un autre fichier local. Le caractère inédit pour le spectateur est déclaré séparément. « Déjà vu » est exclu du dénominateur des films non vus. Les résultats concernent ce petit échantillon de différences, et le repère de trois envies sur dix ne constitue pas un seuil statistique.

Après téléchargement des réponses :

```sh
npm run diagnose:personal-discovery -- --output /tmp/after-dark-experience-pr39 \
  --finish "$HOME/Downloads/reponses-after-dark.json"
```

Le bilan révèle l’origine des films uniquement après vérification du questionnaire complet. Les votes et les rapports restent hors de Git et indépendants du profil.
