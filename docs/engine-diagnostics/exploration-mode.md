# Essayer Exploration

1. Ouvrir **Sélection** dans After Dark et choisir **Exploration** sous les huit tuiles.
2. Régler les critères souhaités dans **Affiner**, puis cliquer sur **Découvrir 10 films**.
3. Utiliser les actions habituelles sur les cartes et cliquer sur **Explorer encore** pour une nouvelle sélection avec les mêmes critères.

Exploration part du catalogue local. Les exclusions, les contraintes obligatoires et le seuil de pertinence de Sélection sont appliqués avant de diversifier. Un film doit aussi avoir un synopsis et au moins un genre renseigné. Une affiche reste facultative. Les films jamais proposés dans Sélection passent en premier. Si ce vivier manque, la page annonce le nombre de films repris du passé. La rotation protège toujours les trente dernières propositions et une liste peut rester incomplète.

La sélection répartit les propositions en fonction des genres, pays, réalisateurs et décennies déjà représentés. Les pays des coproductions sont pris en compte et un champ inconnu ne rapporte aucun avantage de diversification. À nouveauté égale, l’ambiance à éviter réduit la priorité. Les préférences de pays et de langue départagent des niveaux de diversité équivalents. La date et le prochain numéro de séance donnent la graine de départage. Chaque carte indique si le film est inédit dans Sélection ou repris d'une séance ancienne. **Informations** reprend les raisons et avertissements disponibles dans le moteur.

## Vérification sur six séances

Test effectué dans Electron sur deux copies du même catalogue local, avec le profil et l’historique de départ identiques. Aucun filtre supplémentaire et aucune acquisition TMDB. Chaque parcours avance son propre historique à partir du même point de départ. Les titres affichés ont été vérifiés dans l’ordre des rangs enregistrés en SQLite.

| Mesure | Pour moi | Exploration |
| --- | ---: | ---: |
| Films affichés | 60 | 60 |
| Titres distincts | 44 | 60 |
| Films jamais proposés auparavant | 3 | 60 |
| Réapparitions dans les six séances | 16 | 0 |
| Genres distincts par séance, moyenne | 10,33 | 14,83 |
| Pays distincts par séance, moyenne | 9,00 | 11,67 |
| Réalisateurs distincts par séance, moyenne | 9,33 | 11,67 |
| Décennies distinctes par séance, moyenne | 6,00 | 6,00 |

La première exploration comptait dix inédits. L’accès au clavier et le rendu à 410 px et 1160 px ont été vérifiés dans Electron. Une base de test couvre le repli annoncé, les listes courtes et les exclusions, y compris lorsqu’une requête demande de revoir des films récents. Ces chiffres mesurent le renouvellement et la variété des données disponibles. L’envie réelle de regarder les films reste à vérifier dans l’application.
