# Comédie · Comparaison complète

**Deux top 10 complets sur les mêmes 30 films.** Trois titres communs et sept ajouts par rapport au classement SQLite. Les [résultats du premier essai](comparison.md) restent consultables.

## Vérification du protocole

La base source et le profil local portaient des dates de modification antérieures au premier essai. Une nouvelle lecture d’une copie SQLite en mode `query_only`, à la date de référence initiale du 2026-11-29, a reproduit exactement les 30 identifiants TMDB dans leur ordre d’origine, les métadonnées transmises, les critères et le contexte éditorial de l’extrait conservé. Le top 10 correspond au rapport initial. Aucune nouvelle séance, aucune écriture SQLite et aucun appel TMDB.

Lors du premier essai, le fournisseur a signalé `stop` après 207 jetons de sortie sur un plafond de 3 200. Le schéma exigeait un tableau de propositions sans imposer sa longueur. La consigne demandait dix films, mais le tableau de quatre était valide au regard du schéma. La raison pour laquelle le modèle s’est arrêté à quatre reste inconnue.

Le nouvel appel a conservé le plafond de sortie et demandé dix champs de rang obligatoires, contenant chacun un identifiant TMDB, sans texte justificatif. Les dix identifiants reçus sont distincts, appartiennent tous au vivier admissible et respectent la limite de période. **Aucun rejet local.** Les descriptions ci-dessous ont été reformulées à partir des fiches locales. Elles donnent des éléments pour juger les films, sans prétendre restituer le raisonnement du modèle.

## A — Top 10 SQLite

| Rang | Film | TMDB | Rang SQLite | Réalisation | Genres | Éléments de la fiche |
| ---: | --- | ---: | ---: | --- | --- | --- |
| 1 | After Hours (1985) | 10843 | 1 | Martin Scorsese | Comédie, Thriller, Drame | Nuit new-yorkaise et rencontres imprévues. La fiche mentionne le surréalisme et les coïncidences. |
| 2 | Unstoppable (2018) | 554972 | 2 | Kim Min-ho | Crime, Action, Thriller, Comédie | Film d’action criminel autour d’un ancien voyou qui tente de retrouver son épouse kidnappée. |
| 3 | Mediterraneo (1991) | 38251 | 3 | Gabriele Salvatores | Comédie, Romance, Guerre | Des soldats italiens se retrouvent coupés de la guerre sur une île de la mer Égée à la suite de quiproquos. |
| 4 | L'Innocent (2022) | 919573 | 4 | Louis Garrel | Comédie, Crime, Romance | Une mère annonce son mariage avec un homme incarcéré. La fiche associe famille, romance et braquage. |
| 5 | L'Arnaque (1973) | 9277 | 5 | George Roy Hill | Comédie, Crime, Drame | Deux escrocs montent une arnaque liée aux courses hippiques pour se venger d’un gangster. |
| 6 | 3 Idiots (2009) | 20453 | 6 | Rajkumar Hirani | Drame, Comédie | Deux amis recherchent un ancien camarade. La fiche associe souvenirs universitaires et comique burlesque. |
| 7 | ¿Quieres ser mi novia? (2026) | 1601797 | 7 | Ihtzi Hurtado | Comédie, Romance | Comédie romantique. Aucun synopsis dans le catalogue utilisé. |
| 8 | Estômago (2008) | 69335 | 8 | Marcos Jorge | Drame, Comédie, Mystère, Crime | Un cuisinier trouve sa place dans un restaurant. La fiche associe gastronomie, prison et crime. |
| 9 | Le Facteur (1994) | 11010 | 9 | Michael Radford | Comédie, Drame, Romance | Un facteur rencontre Pablo Neruda en exil. Leur amitié se noue autour de la poésie. |
| 10 | Hors normes (2019) | 579245 | 10 | Olivier Nakache, Éric Toledano | Comédie, Drame | Deux responsables associatifs encadrent des jeunes qui accompagnent des enfants et adolescents autistes. |

## B — Top 10 GPT-4o mini

| Rang | Film | TMDB | Rang SQLite | Réalisation | Genres | Éléments de la fiche |
| ---: | --- | ---: | ---: | --- | --- | --- |
| 1 | L'Innocent (2022) | 919573 | 4 | Louis Garrel | Comédie, Crime, Romance | Une mère annonce son mariage avec un homme incarcéré. La fiche associe famille, romance et braquage. |
| 2 | La Mort de Staline (2017) | 402897 | 15 | Armando Iannucci | Comédie, Drame, Histoire | La lutte pour la succession de Staline. La fiche indique explicitement humour noir et satire politique. |
| 3 | Wild Horse Nine (2026) | 891621 | 16 | Martin McDonagh | Comédie, Crime, Thriller | Deux agents de la CIA sur l’île de Pâques à la veille du coup d’État chilien de 1973. La fiche associe comédie, crime et satire. Disponibilité non vérifiée. |
| 4 | ¿Quieres ser mi novia? (2026) | 1601797 | 7 | Ihtzi Hurtado | Comédie, Romance | Comédie romantique. Aucun synopsis dans le catalogue utilisé. |
| 5 | Dangal (2016) | 360814 | 30 | Nitesh Tiwari | Drame, Familial, Comédie | Un ancien lutteur entraîne ses filles pour les Jeux du Commonwealth. La fiche le rattache au drame familial et au sport. |
| 6 | Dedicada A Mi Ex (2019) | 644479 | 14 | Jorge Ulloa | Drame, Comédie | La fiche mentionne une rupture, un groupe de rock, un concours musical et de la comédie à sketches. Aucun synopsis disponible. |
| 7 | Esperando la carroza (1985) | 13651 | 18 | Alejandro Doria | Comédie | Une famille se dispute la prise en charge de la grand-mère. Le synopsis décrit une escalade de rancœurs et de jalousies. |
| 8 | Chat noir, chat blanc (1998) | 1075 | 20 | Emir Kusturica | Comédie, Romance, Crime | Un trafic raté débouche sur un mariage arrangé. La fiche associe dette, crime, romance et comédie anarchique. |
| 9 | Unstoppable (2018) | 554972 | 2 | Kim Min-ho | Crime, Action, Thriller, Comédie | Film d’action criminel autour d’un ancien voyou qui tente de retrouver son épouse kidnappée. |
| 10 | Paradis Express (1997) | 158 | 28 | Thomas Jahn | Comédie, Crime, Action, Drame | Deux malades partent voir la mer et volent sans le savoir une voiture de la mafia. La fiche associe road movie et comédie de gangsters. |

## Écarts

- **Communs** · L'Innocent (2022), ¿Quieres ser mi novia? (2026), Unstoppable (2018).
- **Ajoutés** · La Mort de Staline (2017), Wild Horse Nine (2026), Dangal (2016), Dedicada A Mi Ex (2019), Esperando la carroza (1985), Chat noir, chat blanc (1998), Paradis Express (1997).
- **Retirés** · After Hours (1985), Mediterraneo (1991), L'Arnaque (1973), 3 Idiots (2009), Estômago (2008), Le Facteur (1994), Hors normes (2019).

## Coût et interprétation

Un nouvel appel GPT-4o mini, 8096 jetons d’entrée et 71 jetons de sortie. Estimation au tarif standard de **0,00126 USD**. [Tarif GPT-4o mini](https://developers.openai.com/api/docs/models/gpt-4o-mini)

Ce résultat établit que le reclassement peut produire une liste complète et substantiellement différente sur ce vivier. Son intérêt relatif dépend des verdicts sur les films. Pour une évaluation des deux listes, un verdict sur un titre commun vaut pour les deux et « Déjà vu » reste distinct d’un refus. Les informations de disponibilité restent celles du catalogue local.

[Données structurées](comparison-complete.json)
