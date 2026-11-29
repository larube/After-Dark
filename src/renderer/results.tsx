import { selectionModes, selectionSize, type SelectionMode, type Recommendation } from "../shared/recommendation";
import { useRef, useState, type ReactNode, type Ref } from "react";
import { FilmFranchise } from "./franchises";
import { selectionExplanation, selectionWarnings } from "./selection-explanation";
import { AllocineLink } from "./allocine";

const regions = new Intl.DisplayNames(["fr"], { type: "region" });
const connections: Record<Recommendation["connection"], string> = {
  online: "Catalogue actualisé avec TMDB.",
  cached: "Métadonnées du catalogue local.",
  unconfigured: "TMDB est sans jeton. Recherche dans le catalogue local.",
  offline: "TMDB est inaccessible. Recherche dans le catalogue local.",
  limited: "Limite TMDB atteinte. Recherche dans le catalogue local.",
  unauthorized: "Jeton TMDB refusé ou configuration invalide. Recherche dans le catalogue local.",
  unavailable: "TMDB rencontre une erreur. Recherche dans le catalogue local.",
};
const empty = {
  empty: ["Le catalogue est vide", "Importez un profil contenant des films à découvrir ou configurez TMDB."],
  "no-match": ["Aucun film compatible", "Vous pouvez assouplir vos filtres et relancer la recherche."],
  exhausted: ["Propositions récentes épuisées", "Les films compatibles ont déjà été proposés récemment."],
} as const;

function RecommendationCard({ film, actions, image, editorialReason }: {
  film: Recommendation["films"][number]; actions: ReactNode; image?: string; editorialReason?: boolean;
}) {
  const { title, year, metadata, posterData = image, reasons, warnings } = film;
  const explanation = editorialReason ? reasons[0] : selectionExplanation(film);
  const cautions = selectionWarnings(warnings);
  const [skipped, setSkipped] = useState(false);
  const [franchise, setFranchise] = useState(film.franchise);
  const [verification, setVerification] = useState<"idle" | "pending" | "done" | "error">("idle");
  const detailsSummary = useRef<HTMLElement>(null);
  const verifyButton = useRef<HTMLButtonElement>(null);

  async function verifyFranchise() {
    setVerification("pending");
    try {
      const reply = await window.afterDark.franchises(film.id, true);
      if (!reply.ok) {
        setVerification("error");
        return;
      }
      if (document.activeElement === verifyButton.current) detailsSummary.current?.focus();
      setFranchise(reply.data[0]);
      setVerification("done");
    } catch {
      setVerification("error");
    }
  }
  return <article className={skipped ? "film-card film-card-skipped" : "film-card"}>
    <div className="poster-mount">
      {posterData ? <img className="poster" src={posterData} alt="" /> :
        <div className="poster poster-empty"><span aria-hidden="true">◈</span><span>Affiche indisponible</span></div>}
    </div>
    <div className="film-copy">
      <header className="film-heading" hidden={skipped}>
        <h3>{title}</h3>
        {(year || metadata.minutes) && <p className="film-meta">{[year,
          metadata.minutes ? `${metadata.minutes} min` : undefined].filter(Boolean).join(" · ")}</p>}
      </header>
      <div className="film-body">
        <div hidden={skipped}>
          {explanation && <p className="film-reason">{explanation}</p>}
          {cautions.length > 0 && <p className="warning film-cautions">
            <strong>À garder en tête</strong> · {cautions.join(" · ")}
          </p>}
          {actions}
        </div>
        {skipped && <p className="film-skipped-label" role="status"><strong>{title}</strong> · Mis de côté pour cette sélection</p>}
        <button type="button" className="text-action film-skip"
          aria-label={skipped ? `Annuler « Pas ce soir » pour ${title}` : `Pas ce soir · ${title}`}
          onClick={() => setSkipped(!skipped)}>
          <span aria-hidden="true">{skipped ? "↶" : "–"}</span> {skipped ? "Annuler « Pas ce soir »" : "Pas ce soir"}
        </button>
        <div hidden={skipped} className="film-secondary">
          <details className="film-details">
            <summary ref={detailsSummary}>Informations</summary>
            {metadata.countries.length > 0 && <p className="film-meta">{metadata.countries.map((code) => regions.of(code)).join(", ")}</p>}
            {metadata.genres.length > 0 && <p className="film-meta">{metadata.genres.join(" · ")}</p>}
            {metadata.directors.length > 0 && <p className="film-meta">Réalisation · {metadata.directors.join(", ")}</p>}
            {(metadata.fullSynopsis || metadata.synopsis) && <p className="synopsis">{metadata.fullSynopsis || metadata.synopsis}</p>}
            {reasons.length > 0 && <ul aria-label="Raisons de la recommandation">{reasons.map((item, index) => <li key={index}>{item}</li>)}</ul>}
            {warnings.map((warning, index) => <p key={index} className="warning">{warning}</p>)}
            <AllocineLink title={title} year={year} />
            {!franchise && verification !== "done" && <div>
              <button ref={verifyButton} className="text-action" type="button" aria-disabled={verification === "pending"}
                onClick={() => { if (verification !== "pending") void verifyFranchise(); }}>
                {verification === "pending" ? "Vérification en cours…" : "Vérifier la saga sur TMDB"}
              </button>
              {verification === "error" && <p role="alert" className="warning">Impossible de vérifier la saga sur TMDB. Réessayer est possible.</p>}
            </div>}
          </details>
          {franchise && <FilmFranchise movieId={film.id} franchise={franchise} />}
        </div>
      </div>
    </div>
  </article>;
}

export function Results({ category, discoveryAi, headingRef, result, posters, selectionNumber, loading, ready, error, repeat, filmActions }: {
  category?: SelectionMode; discoveryAi?: true;
  headingRef?: Ref<HTMLHeadingElement>; result?: Recommendation; posters?: Record<number, string>; selectionNumber?: number; loading: boolean; ready: boolean; error: string; repeat: (allowRecent: boolean) => void;
  filmActions: (film: Recommendation["films"][number], loading: boolean) => ReactNode;
}) {
  const exploration = category === "exploration";
  const editorial = category === "editorial" || discoveryAi === true;
  const heading = discoveryAi && category ? `${selectionModes[category]} · Découverte IA` : editorial ? "Découverte éditoriale assistée par IA"
    : exploration ? "Votre exploration à l’affiche" : "Votre sélection à l’affiche";
  return <section className="results" aria-labelledby="results-heading">
    <header className="results-header">
      <h2 id="results-heading" ref={headingRef} tabIndex={-1}>{heading}</h2>
      {!!result?.films.length && <p className="results-count">{result.films.length} film{result.films.length > 1 ? "s" : ""}</p>}
      <p role="status" className="live-status">
        {loading ? "Recherche en cours…" : result && !editorial ? connections[result.connection] : ""}
      </p>
    </header>
    {error && <p className="notice error" role="alert">{error}</p>}
    {loading && <div className="loading-bar" aria-hidden="true" />}
    {result && <div aria-busy={loading}>
      {!result.personalized && !exploration && !editorial && <p className="profile-note">Votre profil a encore peu de signaux exploitables. La sélection s’appuie sur le catalogue et vos critères.</p>}
      {exploration && !!result.exploration?.previouslyOffered && <p className="profile-note" role="status">
        Le vivier inédit ne suffit pas à compléter cette exploration. Films déjà proposés, hors historique récent · {result.exploration.previouslyOffered}.
      </p>}
      {result.status !== "ready" && <div className="empty"><h3>{empty[result.status][0]}</h3>
        <p>{editorial ? "Aucune proposition éditoriale n’a passé la vérification TMDB et les contrôles locaux."
          : exploration && result.status === "exhausted" ? "Tous les films admissibles figurent dans l’historique récent. Modifie les filtres ou reviens après d’autres sélections."
          : exploration && result.status === "no-match" ? "Aucun film assez proche de tes goûts avec les données et les filtres actuels."
          : result.status === "no-match" && category && category !== "personal"
          ? `Aucun film admissible pour « ${selectionModes[category]} » avec les données et les filtres actuels.` : empty[result.status][1]}</p>
      </div>}
      {category && category !== "personal" && result.films.length > 0 && result.films.length < selectionSize &&
        <p className="profile-note">{result.films.length} sur {selectionSize} proposés pour « {selectionModes[category]} »
          {editorial ? ". Seules les propositions vérifiées et compatibles avec tes critères sont affichées."
            : exploration ? ". Les autres films ne passent pas le seuil de pertinence ou sont écartés par les critères et l’historique récent."
            : " avec les critères actuels et l’historique récent."}</p>}
      {result.films.length > 0 && <div className="film-list" key={selectionNumber}>
        <div className="featured">
          <RecommendationCard key={result.films[0].id} film={result.films[0]} image={posters?.[result.films[0].id]} actions={filmActions(result.films[0], loading)} editorialReason={exploration || editorial} />
        </div>
        {result.films.length > 1 && <ol className="alternatives" start={2} role="list" aria-label="Propositions suivantes">
          {result.films.slice(1).map((film) => <li key={film.id}>
            <RecommendationCard film={film} image={posters?.[film.id]} actions={filmActions(film, loading)} editorialReason={exploration || editorial} />
          </li>)}
        </ol>}
      </div>}
      {result.status !== "empty" && <div className="actions">
        <button className="button" type="button" disabled={loading || !ready || (exploration && result.status !== "ready")} onClick={() => repeat(false)}>{exploration ? "Explorer encore" : discoveryAi ? "Autres propositions IA" : "Autres propositions"}</button>
        {!exploration && !editorial && result.status === "exhausted" && <button className="button button-quiet" type="button" disabled={loading || !ready}
          onClick={() => repeat(true)}>Revoir des propositions récentes</button>}
      </div>}
    </div>}
  </section>;
}
