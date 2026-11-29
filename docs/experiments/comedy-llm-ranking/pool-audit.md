# Audit du vivier Comédie de la PR53

**Le filtre général de pertinence et la profondeur du vivier sont les deux points à tester en priorité.** Sur 615 fiches étiquetées Comédie, 316 échouent au seul filtre général de pertinence et 91 autres sont admissibles mais absentes du vivier de 30. Le reclassement a changé sept des dix films, avec autant d’envies franches. L’expérience ne permet pas d’attribuer les refus au classement, au filtre ou à la couverture du catalogue.

## Périmètre et reproduction

Audit au 29 novembre 2026 sur le moteur 1.9.0 (`9bfbadf`). La copie de travail de la PR53 était temporaire. Les horodatages de la base et du JSON sources précèdent la projection initiale conservée localement. Une nouvelle copie cohérente a été interrogée avec `query_only`. Les données projetées, les critères, les **30 identifiants TMDB ordonnés** et le top 10 ont été vérifiés à l’identique. Les préférences de composition de production, les exclusions de franchises et du profil JSON, la rotation et l’exposition étaient actives. Aucune contrainte locale de pays, de langue ou de durée n’était configurée. Aucune acquisition, aucun appel OpenAI, aucune écriture SQLite et aucune création de séance. [Protocole et listes de la PR53](comparison-complete.md)

## Pipeline observé

| Étape | Mécanisme | Effet observé ou vérifiable |
|---|---|---|
| Acquisition | En séance réelle, Comédie utilise `baseline`. Discover cible le genre TMDB 35. Trois flux combinent popularité depuis 1970, meilleure moyenne par décennie et moyenne avec 25 à 1 500 votes depuis 1970. Un quatrième flux pré-1970 intervient un tour sur quatre, avec jusqu’à deux titres transmis. | Le flux tourne sur six décennies et quatre pages, avec 35 votes minimum pour les deux premiers flux. Ces plafonds, le tri et la pagination peuvent limiter la couverture des titres moins votés. |
| Cache et identité | Les flux sont intercalés et dédupliqués par identifiant TMDB. L’acquisition historique charge au plus 18 détails par séance, par groupes de trois. Les fiches TMDB fraîches (30 jours) évitent une nouvelle requête de détail. | Les filtres obligatoires restent contrôlés localement. Une seule langue obligatoire peut être poussée dans les requêtes générales. Le troisième flux fait tourner pays et langues demandés ou préférés. Aucun de ces filtres n’était actif pour l’expérience. |
| Admissibilité | Films vus, refus SQLite, verdicts explicites JSON, franchises, qualité de contenu et genre. La présence du genre Comédie suffit au contrôle de genre. | 478 fiches Comédie franchissent ces premiers contrôles. Les comédies hybrides, y compris des drames ou des polars, peuvent passer quelle que soit la place du genre dans la fiche. |
| Score et seuils | Affinité `personal`, réputation pondérée, règle de période. Sur cet instantané, le seuil demande une somme de preuves d’au moins 1,5 et soit une affinité ≥ 1, soit une contribution brute de réputation ≥ 1,5. | La réputation brute est ramenée vers une moyenne neutre de 6,5 par un a priori de 50 votes. Une réputation absente vaut 0. Son bonus positif de classement décroît quand l’affinité monte, mais la porte d’admissibilité utilise la contribution brute. |
| Rotation et composition | Les 30 dernières entrées d’historique nourrissent la rotation. À chaque place, le moteur tient compte des traits, de la langue, de la décennie et de l’exposition. La composition départage ensuite les scores comparables pour la période et la géographie. | Le score brut et l’ordre final diffèrent. Le plafond d’ancienneté sous 1970 et la préférence de composition depuis 1980 sont deux mécanismes distincts. Les deux bras ont reçu le même vivier composé de 30 films. |

La séance de PR53 a exploité le catalogue existant. Les sources Discover, les requêtes historiques exactes et le rendement par flux ne sont pas reconstituables à partir de cette seule projection. Les biais d’acquisition sont donc des mécanismes vérifiables dans le code, avec un impact causal encore indéterminé. [TMDB](../../../src/main/tmdb.ts) · [Acquisition](../../../src/main/acquire.ts) · [Classement](../../../src/domain/recommendation.ts) · [Composition](../../../src/domain/selection-composition.ts) · [Historique](../../../src/db/recommendations.ts)

## Décompte des candidats

| Population | Films |
|---|---:|
| Catalogue local hors démos | 1 845 |
| Fiches portant le genre Comédie | 615 |
| Après genre, exclusions utilisateur, contenu et filtres obligatoires | 478 |
| Après filtre général de pertinence, avant politique de période et rotation | 150 |
| Après politique de période, avant rotation | 136 |
| Après rotation | 121 |
| Vivier composé utilisé par les deux bras | 30 |
| Admissibles absents de ce vivier | 91 |

Causes relevées dans les 615 fiches Comédie. Les causes cumulées peuvent se recouper. Le moteur évalue les seuils de score seulement après les premières exclusions.

| Cause | Films concernés | Cause unique |
|---|---:|---:|
| Preuves de pertinence insuffisantes | 328 | 316 |
| Déjà vu selon SQLite | 66 | 64 |
| Qualité ou nature du contenu | 58 | 57 |
| Seuil d’affinité de période | 23 | 14 |
| Proposé récemment | 18 | 15 |
| Refus explicite SQLite | 10 | 9 |
| Exclusion explicite JSON | 4 | 3 |
| Franchise bloquée | 2 | 1 |

Diagnostic hors séance, en vidant uniquement l’ensemble des films récents et en conservant la pénalité d’exposition. Le top 10 partage alors 2 films avec le top 10 testé, et le vivier de 30 en partage 17. La rotation change donc beaucoup **qui** est présenté sur cet instantané. Aucun verdict ne permet de dire si la liste sans rotation serait meilleure. Sur les 30 films testés, 25 ont déjà été exposés, 17 au moins deux fois. Ces nombres sont agrégés pour préserver l’historique privé.

## Les 30 films

Le rang brut est calculé parmi les 121 admissibles après rotation, avant composition. Le score au choix comprend les ajustements de la place concernée. Il ne donne pas une échelle commune entre places. « Rép. » est la contribution de réputation après modulation par l’affinité, non la moyenne des votes. L’affinité est multipliée par 1,6 dans le score. La pénalité de période est nulle pour ces 30 films, qui datent tous de 1970 ou après. Il n’y a ni bonus de rareté ni bonus éditorial propre à Comédie.

| Composé | Film (année) | Rang brut admissible | Affinité | Rép. | Score brut → au choix | Autres genres | Pays | Réalisation | Mots-clés¹ | Synopsis² |
|---:|---|---:|---:|---:|---:|---|---|---|---|---:|
| 1 | After Hours (1985) | 1 | 2,04 | 0,00 | 3,26 → 2,73 | Thriller, Drame | US | Martin Scorsese | 24 · thief, suicide | 219 |
| 2 | Unstoppable (2018) | 3 | 1,28 | 0,00 | 2,05 → 1,53 | Crime, Action, Thriller | KR | Kim Min-ho | 1 · gangster | 242 |
| 3 | Mediterraneo (1991) | 27 | 0,92 | 0,08 | 1,55 → 1,47 | Romance, Guerre | IT | Gabriele Salvatores | 5 · army, island | 160 |
| 4 | L'Innocent (2022) | 2 | 1,29 | 0,00 | 2,06 → 1,36 | Crime, Romance | FR | Louis Garrel | 5 · prison, wedding | 121 |
| 5 | L'Arnaque (1973) | 39 | 0,38 | 0,91 | 1,51 → 1,30 | Crime, Drame | US | George Roy Hill | 15 · heist, 1930s | 548 |
| 6 | 3 Idiots (2009) | 33 | 0,48 | 0,75 | 1,52 → 1,26 | Drame | IN | Rajkumar Hirani | 20 · friends, flashback | 939 |
| 7 | ¿Quieres ser mi novia? (2026) | 17 | 1,03 | 0,00 | 1,65 → 0,93 | Romance | MX | Ihtzi Hurtado | 2 · love | — |
| 8 | Estômago (2008) | 26 | 0,90 | 0,12 | 1,56 → 0,85 | Drame, Mystère, Crime | BR, IT | Marcos Jorge | 6 · prison, prostitute | 327 |
| 9 | Le Facteur (1994) | 4 | 1,28 | 0,00 | 2,05 → 0,82 | Drame, Romance | IT, FR, BE | Michael Radford | 10 · melancholy, 1950s | 734 |
| 10 | Hors normes (2019) | 30 | 0,80 | 0,24 | 1,52 → 0,76 | Drame | BE, FR | Olivier Nakache, Éric Toledano | 18 · assertive, witty | 319 |
| 11 | Des nouilles aux haricots noirs (2009) | 13 | 1,08 | 0,00 | 1,72 → 0,73 | Drame, Romance | KR | Lee Hae-jun | 7 · suicide attempt, isolation | 637 |
| 12 | แฟนฉัน (2003) | 19 | 1,02 | 0,00 | 1,62 → 0,72 | Romance | TH | อดิสรณ์ ตรีสิริเกษม et al. (6) | 3 · 1980s, rural area | — |
| 13 | Les Frères Sisters (2018) | 12 | 1,08 | 0,00 | 1,72 → 0,99 | Western, Drame | FR, ES, BE, RO, US | Jacques Audiard | 11 · hitman, 19th century | 500 |
| 14 | Dedicada A Mi Ex (2019) | 23 | 0,48 | 0,81 | 1,58 → 0,84 | Drame | CO, EC, US | Jorge Ulloa | 7 · heartbreak, fame | — |
| 15 | La Mort de Staline (2017) | 7 | 1,20 | 0,00 | 1,91 → 0,77 | Drame, Histoire | BE, CA, FR, GB, US | Armando Iannucci | 18 · dark comedy, satire | 202 |
| 16 | Wild Horse Nine (2026) | 5 | 1,28 | 0,00 | 2,05 → 0,92 | Crime, Thriller | GB, US | Martin McDonagh | 8 · 1970s, witty | 148 |
| 17 | Memories of Matsuko (2006) | 68 | 0,60 | 0,41 | 1,36 → 0,87 | Drame | JP | 中島哲也 | 9 · investigation, murder | 534 |
| 18 | Esperando la carroza (1985) | 51 | 0,65 | 0,41 | 1,45 → 0,70 | — | AR | Alejandro Doria | 10 · suicide, family relationships | 621 |
| 19 | Riget II (1998) | 14 | 1,07 | 0,00 | 1,72 → 0,64 | Mystère, Fantastique, Horreur, Drame | BE, DK, FR, DE, IT, NL, NO, SE | Lars von Trier | 1 · — | — |
| 20 | Chat noir, chat blanc (1998) | 46 | 0,77 | 0,24 | 1,47 → 0,71 | Romance, Crime | FR, DE, YU, CS | Emir Kusturica | 15 · parent child relationship, anarchic comedy | 542 |
| 21 | Mary (2017) | 43 | 0,34 | 0,95 | 1,49 → 0,87 | Drame | GB, US | Marc Webb | 11 · teacher, school | 111 |
| 22 | Le Braquage du siècle (2020) | 10 | 1,11 | 0,00 | 1,78 → 0,81 | Thriller, Crime | AR, US | Ariel Winograd | 3 · heist, bank robbery | 167 |
| 23 | Bianca (1984) | 16 | 1,05 | 0,00 | 1,68 → 0,68 | Drame, Mystère | IT | Nanni Moretti | 5 · investigation, 1980s | 299 |
| 24 | Boogie Nights (1997) | 25 | 0,95 | 0,06 | 1,57 → 0,97 | Drame | US | Paul Thomas Anderson | 29 · melancholy, mother son relationship | 485 |
| 25 | Love Exposure (2008) | 20 | 1,01 | 0,00 | 1,61 → 0,61 | Drame, Romance | JP | Sion Sono | 13 · philosophical, love | 354 |
| 26 | Kiler (1997) | 11 | 1,08 | 0,00 | 1,73 → 0,59 | Action, Crime | PL | Juliusz Machulski | 3 · mafia | — |
| 27 | Bingo (2017) | 24 | 0,93 | 0,09 | 1,58 → 0,58 | Drame | BR | Daniel Rezende | 6 · 1980s, clown | 434 |
| 28 | Paradis Express (1997) | 28 | 0,87 | 0,15 | 1,53 → 0,58 | Crime, Action, Drame | DE | Thomas Jahn | 13 · car race, dying and death | 354 |
| 29 | Chungking Express (1994) | 45 | 0,37 | 0,88 | 1,48 → 0,58 | Drame, Romance | HK | Wong Kar-wai | 11 · police, drug smuggling | 383 |
| 30 | Dangal (2016) | 53 | 0,49 | 0,65 | 1,44 → 0,54 | Drame, Familial | IN | Nitesh Tiwari | 23 · excited, parent child relationship | 155 |

¹ Nombre de mots-clés distincts, suivi d’au plus deux exemples. La ligne privilégie les marqueurs explicites d’humour lorsqu’ils sont présents, puis les contributions positives de mots-clés. La présence d’un mot-clé ne prouve ni la tonalité dominante ni l’intérêt du film.

² Longueur du synopsis local en caractères. Le test d’origine a transmis jusqu’à 850 caractères. La longueur mesure la disponibilité du texte. Elle ne vérifie ni sa qualité éditoriale ni son exactitude.

- **Vivier varié, tonalité peu documentée.** Les 30 films couvrent 26 codes pays, coproductions incluses, et 29 datent de 1980 ou après. Les genres additionnels les plus fréquents sont Drame (20), Crime (9) et Romance (9). Les 30 ont un crédit de réalisation et des mots-clés. Vingt-cinq ont un synopsis, dont 15 atteignent 300 caractères. Vingt-sept ont une réputation renseignée. Un seul film du vivier porte le mot-clé exact `dark comedy`, et c’est aussi le seul avec `satire`. Ces deux marqueurs exacts sont des sondes conservatrices, avec une couverture inconnue selon la langue et la fiche.
- **Les principaux points d’appui ne décrivent souvent pas l’humour.** L’affinité médiane est de 0,98, de 0,34 à 2,04. La part des contributions absolues d’affinité est de 57 % pour les mots-clés, 21 % pour les genres, 13 % pour les pays et 9 % pour les réalisateurs. L’étiquette Comédie seule apporte entre 0,045 et 0,101. Trois films seulement portent au moins une contribution nette négative, et aucune n’atteint en valeur absolue 0,15. *After Hours* tire +1,56 de son réalisateur. *Unstoppable* tire +0,86 de `gangster`, et *¿Quieres ser mi novia?* +0,71 de `love`, avec aucun synopsis local. Ces associations justifient leur score, mais donnent peu de preuves sur le type d’humour recherché.
- **La réputation ouvre aussi une voie d’accès.** *L’Arnaque* et *3 Idiots* entrent dans le top 10 avec respectivement 0,38 et 0,48 d’affinité, et des contributions de réputation au classement de +0,91 et +0,75. À l’inverse, *La Mort de Staline* et *Wild Horse Nine* passent via l’affinité sans contribution de réputation au classement. *Wild Horse Nine* est enregistré localement avec le statut `Released`. La disponibilité réelle demeure non vérifiée.
- **L’ordre résulte de la composition, de l’exposition et du score.** Six films du top 10 viennent d’au-delà du rang brut 10. Huit films du vivier composé viennent d’au-delà du rang brut 30. *Mediterraneo* passe du rang brut 27 à la place 3. *Wild Horse Nine* et *La Mort de Staline*, rangs bruts 5 et 7, terminent aux places 16 et 15 du vivier composé. C’est l’effet cumulé du parcours de sélection. Les données ne permettent pas d’attribuer la pertinence de ces changements à un seul mécanisme.
- **Un cas limite de contenu.** *Riget II* combine des traces de diffusion TV et de sortie en salle, avec 280 minutes et aucun synopsis dans le cache. Le filtre local le conserve sur la foi des informations disponibles et l’expérience complète ne le retient dans aucun top 10. Il illustre l’écart entre disposer d’un identifiant et bien comprendre l’œuvre.

## Hors du vivier

- **Absence du catalogue.** Une sonde par titre normalisé et année, avec titres originaux et alias locaux, ne trouve pas *Serial Mom* (1994), *Sightseers* (2012), *The Guard* (2011), *Get Duked!* (2019), *Black Dynamite* (2009) ni *The Death of Dick Long* (2019). Ces titres sont des exemples exploratoires, sans verdict ni validation TMDB. Un alias absent ou une année discordante peut produire un faux manque. Par exemple, *Acción mutante* est retrouvé localement en 1993 après un premier sondage infructueux sur 1992. Cette sonde ne mesure ni le rappel du catalogue ni la pertinence des titres manquants.
- **Présents mais exclus.** *Four Lions* (affinité 0,77, score brut 1,23) et *Joyeuses Funérailles* (0,66 et 1,06) sont écartés uniquement par le filtre général de pertinence. Tous deux ont le mot-clé local `dark comedy`, et *Four Lions* porte aussi `satire`. Leur réputation est absente du cache. Parmi les 316 exclus par ce seul filtre, 10 portent le marqueur exact `dark comedy` et 9 `satire`, avec recouvrement possible. Certains de ces marqueurs existent aussi sur des fiches ambiguës ou peu adaptées à une séance. Les exclusions de visionnage, de refus et de franchise restent appliquées.
- **Admissibles mais hors des 30.** Les 91 films comptent 63 synopsis, 72 fiches avec des mots-clés et 89 réputations renseignées. Par exemple, *Adele n’a pas encore diné* (rang brut 8) porte `parody`, *Le Loup-Garou de Londres* (rang 15) associe Comédie et Horreur, et *Rosebush Pruning* (rang 18) porte `dark comedy` et `social satire`. Aucun verdict ne confirme leur intérêt. Le dernier exemple reste à vérifier pour sa disponibilité réelle. Ces cas montrent que le top 30 composé masque aussi des options déjà admissibles.

## Ce que disent les verdicts

Les deux listes réunissent 17 films distincts, dont trois communs. Le bilan par liste fourni par l’utilisateur est reproduit ci-dessous. Les listes se recouvrent et les agrégats ne permettent pas de reconstituer les verdicts individuels ni de calculer des corrélations fiables entre un attribut et un refus. « Déjà vu » est compté à part.

| Classement | Envie | Peut-être | Non | Déjà vu |
|---|---:|---:|---:|---:|
| SQLite | 1 | 3 | 6 | 0 |
| GPT-4o mini | 1 | 4 | 4 | 1 |

- Parmi les films non signalés comme vus au test, les taux d’envie observés sont de 1/10 et 1/9. Les refus passent de 6 à 4 en nombre absolu. Avec un seul test et trois titres communs, cet écart ne démontre pas un gain reproductible.
- Les sept ajouts du LLM comportent quatre Drames et trois films tagués Crime, contre six et deux parmi les sept titres retirés. Leur affinité médiane calculée est de 0,77 contre 0,90 pour les retraits. *La Mort de Staline*, signalée comme « Envie », est un cas où le reclassement retrouve un film de satire et de comédie noire, déjà bien classé avant composition (rang brut 7). *Wild Horse Nine*, signalé « Peut-être », combine Comédie et Crime et bénéficie d’une contribution de réalisateur de +0,33. Ces deux cas ne permettent pas d’identifier un trait commun aux envies ou aux refus.

## Trois hypothèses à départager

| Priorité | Hypothèse | Éléments observés et limite |
|---|---|---|
| 1 | Le seuil général filtre des rapprochements éditoriaux plausibles lorsque les signaux sont faibles ou la réputation inconnue. | Il explique seul 316 exclusions, avec des contre-exemples documentés sur l’humour noir et la satire. Les fiches exclues par ce seul seuil n’ont une réputation que dans 175 cas sur 316. L’écart avec les 116 sur 121 admissibles reflète notamment le rôle de la réputation dans le seuil. Sans verdict sur ces titres, l’ampleur du gain possible reste inconnue. |
| 2 | Le vivier composé de 30 est trop étroit pour départager classement et qualité du vivier. | 91 films admissibles restent hors test et sept changements de titres à vivier constant n’ont ajouté aucune envie franche. La rotation et la composition expliquent une partie du déplacement de rang. Leurs effets sur l’intérêt n’ont pas été mesurés séparément. |
| 3 | Les indices disponibles décrivent mal les nuances d’humour et de rejet. | Les fiches varient en complétude. L’affinité apprend à partir de 167 films avec évaluation, avec 7 signaux nets négatifs contre 139 positifs et 21 neutres. Le refus explicite est une exclusion individuelle. Le JSON n’alimente pas l’affinité classique. Les flux Discover ciblent des genres et des niveaux de votes, ce qui peut aussi réduire certaines formes d’humour présentes dans le catalogue. Les données actuelles ne séparent pas ces effets. |

## Une prochaine expérience

Organiser un seul **test à l’aveugle à catalogue figé** sur trois lots de six films distincts. Prendre un lot dans le vivier de 30, un autre parmi les 91 admissibles hors vivier et le dernier parmi les films exclus **uniquement** par le seuil général de pertinence. Ce dernier lot sert à tester l’utilité du seuil en évaluation, hors application et sans changer ses règles.

Figer la date et les contraintes PR53. Conserver dans les trois lots toutes les autres exclusions, y compris la rotation, les refus et les franchises. Écarter les 17 films déjà évalués dans cette comparaison. Avec une graine fixée avant les votes, rechercher des lots comparables par présence de synopsis et répartir de façon comparable les marqueurs d’humour explicites lorsque les fiches le permettent. Documenter les écarts restants et présenter les films dans un ordre mélangé, avec les mêmes champs et sans montrer leur lot ni leur score. Aucun appel réseau ni écriture de séance.

Comparer le nombre et la proportion d’« Envie » parmi les films non vus, puis les « Peut-être », « Non » et « Déjà vu » séparément. Un meilleur lot hors top 30 orienterait vers la profondeur du vivier ou la composition. Un meilleur lot sous seuil orienterait vers un contrôle ciblé du seuil et de ses données. Avec six films par lot, ces différences resteraient exploratoires. Une absence de différence nette laisserait la question ouverte, y compris du côté de l’acquisition.
