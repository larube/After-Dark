import type { SelectionCategory } from "../shared/recommendation";

type EditorialCategory = {
  instruction: string;
  period?: { fromYear: number; maxExceptions: number } | null;
};

export const editorialCategories: Record<SelectionCategory, EditorialCategory> = {
  personal: { instruction: "Explore librement différents genres, pays, décennies et registres en t’appuyant sur plusieurs dimensions du profil." },
  classics: {
    instruction: "Propose des films de répertoire sortis depuis au moins dix ans, dont la réputation est étayée par suffisamment de votes TMDB. Explore aussi les classiques anciens.",
    period: null,
  },
  gems: {
    instruction: "Privilégie des films moins exposés mais suffisamment documentés, avec une réputation TMDB favorable et étayée. Cherche des rapprochements personnels précis, sans confondre faible popularité et qualité.",
  },
  horror: {
    instruction: "Propose des films du genre Horreur où la peur, l’angoisse ou le malaise horrifique sont centraux. Évite les œuvres manifestement familiales ou destinées aux enfants. L’animation horrifique adulte est admise.",
  },
  thriller: {
    instruction: "Propose des thrillers, des films de suspense ou des thrillers psychologiques à composante criminelle ou mystérieuse. Une tonalité sombre seule ne suffit pas.",
  },
  drama: {
    instruction: "Propose des films du genre Drame. Varie les ressorts narratifs, les rythmes et les tonalités, y compris lumineuses ou énergiques.",
  },
  comedy: {
    instruction: `Pour cette séance Comédie, l’humour doit être une composante réelle du film. Cherche des films identifiés comme comédies, y compris les hybrides où le comique compte vraiment : humour noir, satire, absurde, comédie criminelle ou dramatique.
Explore aussi les comédies de personnages et les registres plus légers. Les goûts pour le sombre, la violence ou l’expérimental ne sont pas des exigences de cette séance.
Varie les styles comiques, les pays et les décennies. Privilégie les films depuis la date indiquée dans period et réserve les places plus anciennes aux classiques dont l’intérêt pour ce profil est particulièrement plausible.`,
    period: { fromYear: 1980, maxExceptions: 2 },
  },
  scifi: {
    instruction: "Propose des films des genres Science-fiction ou Fantastique, avec des approches variées du monde imaginaire ou du concept spéculatif.",
  },
};
