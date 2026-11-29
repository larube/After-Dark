# Reclassement LLM de Comédie

Cette expérience compare la sélection locale d’After Dark 1.9.0 à un reclassement des mêmes candidats par GPT-4o mini. L’hypothèse est que l’association des synopsis et des nuances du profil peut faire remonter des comédies qui suscitent davantage d’intérêt. Une liste différente ne suffit pas à valider cette hypothèse.

## Protocole

1. Figer le catalogue SQLite et son historique dans une copie temporaire ouverte avec `query_only`. Reprendre les critères de la dernière séance Comédie et utiliser la même date de référence pour les deux bras.
2. Exécuter le moteur de production (`personal` et `relevance-personal`, commit `9bfbadf`) sans acquisition. Conserver l’admissibilité, les exclusions SQLite et JSON, les franchises bloquées, la rotation récente, l’exposition et la composition. Étendre le classement à 30 places et vérifier que les dix premières correspondent exactement à la sélection normale.
3. Envoyer une seule requête à `gpt-4o-mini`, avec le contexte de goût du profil éditorial validé ainsi que les titres, années, réalisateurs, genres, mots-clés et synopsis disponibles. Les candidats sont présentés dans l’ordre de leur identifiant local, sans leur rang SQLite. Le modèle doit choisir dix films distincts du vivier et ancrer chaque proposition dans des éléments vérifiables.
4. Vérifier localement l’appartenance au vivier admissible, l’unicité des identités, la limite d’ancienneté et les éléments cités. Publier les identifiants TMDB et les justifications reformulées à partir des seuls éléments vérifiés. La préparation et la validation n’ont écrit ni dans SQLite ni dans l’historique.

## Limites

- Une seule catégorie, un seul instantané et un seul appel. Une réponse partielle est conservée telle quelle après validation, sans complément ni seconde tentative.
- Les 30 candidats proviennent du moteur actuel. L’expérience ne mesure pas la capacité du modèle à découvrir des films au-delà de ce vivier.
- Le catalogue local peut contenir des fiches incomplètes ou périmées. Aucun appel TMDB n’a été effectué pour vérifier la disponibilité ou enrichir les fiches.
- Les éléments cités sont vérifiés contre la fiche disponible, pas contre le film lui-même. Les justifications décrivent des pistes d’intérêt à évaluer.
- Le taux historique de deux envies sur dix vient d’une autre séance. Il ne constitue pas un résultat de contrôle pour cette comparaison.
- Seule une évaluation personnelle des propositions permet de juger leur intérêt. Une liste partielle ne permet pas de comparer des taux sur dix films.

[Résultats détaillés](comparison.md) · [Résultats structurés](comparison.json)

## Deuxième essai

Le [rapport complet](comparison-complete.md) et ses [données structurées](comparison-complete.json) comparent deux listes de dix films. Le vivier initial et le classement SQLite ont été reproduits avant l’unique nouvel appel. Les résultats du premier essai sont conservés séparément.
