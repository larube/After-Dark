import { createHash } from "node:crypto";
import { z } from "zod";
import type { DiscoveryExperiment } from "./personal-discovery";

const voteLabels = { envie: "Envie", peut_etre: "Peut-être", non: "Non", deja_vu: "Déjà vu" } as const;
const vote = z.enum(Object.keys(voteLabels) as [keyof typeof voteLabels, ...(keyof typeof voteLabels)[]]);
const id = z.string().regex(/^[a-f0-9]{16}$/);
const arm = z.enum(["fixed-reference", "affinity", "network-reference", "acquisition"]);
const manifestSchema = z.strictObject({
  session: id,
  cards: z.record(id, z.strictObject({ arm, title: z.string() })),
});
const responseSchema = z.strictObject({
  session: id, answers: z.record(id, z.strictObject({ vote, unknown: z.boolean() })),
  diversity: z.enum(["faible", "moyenne", "forte"]), repetition: z.enum(["non", "oui", "incertain"]),
});
type Film = DiscoveryExperiment["results"][number]["rounds"][number]["films"][number];

export function prepareDiscoveryBallot(report: DiscoveryExperiment, seed: string) {
  const hash = (input: string) => createHash("sha256").update(seed).update("\0").update(input).digest("hex");
  const manifest: z.infer<typeof manifestSchema> = {
    session: hash("session:" + JSON.stringify(report.results.map(({ arm, rounds }) =>
      [arm, rounds.map(({ films }) => films.map(({ key }) => key))]))).slice(0, 16),
    cards: {},
  };
  const cards: { id: string; film: Film }[] = [];
  const used = new Set<string>();
  const byArm = (key: z.infer<typeof arm>) => new Map(report.results.filter(({ arm }) => arm === key)
    .flatMap(({ rounds }) => rounds.flatMap(({ films }) => films.map((film) => [film.key, film] as const))));
  for (const [left, right] of [["fixed-reference", "affinity"], ["network-reference", "acquisition"]] as const) {
    const a = byArm(left);
    const b = byArm(right);
    const exclusive = (from: typeof a, other: typeof a) => [...from.values()]
      .filter(({ key }) => !other.has(key) && !used.has(key))
      .sort((x, y) => hash("sample:" + x.key).localeCompare(hash("sample:" + y.key)));
    const pools = [exclusive(a, b), exclusive(b, a)];
    const size = Math.min(3, ...pools.map(({ length }) => length));
    if (!size) continue;
    for (const [index, source] of [left, right].entries()) {
      for (const film of pools[index].slice(0, size)) {
        used.add(film.key);
        const cardId = hash("card:" + film.key).slice(0, 16);
        manifest.cards[cardId] = { arm: source, title: film.title };
        cards.push({ id: cardId, film });
      }
    }
  }
  return { manifest, cards: cards.sort((a, b) => hash("order:" + a.id).localeCompare(hash("order:" + b.id))) };
}

export function revealDiscoveryBallot(rawManifest: unknown, rawResponses: unknown) {
  const { session, cards } = manifestSchema.parse(rawManifest);
  const { answers, ...response } = responseSchema.parse(rawResponses);
  const entries = Object.entries(cards);
  if (session !== response.session || !entries.length || Object.keys(answers).length !== entries.length ||
    entries.some(([id]) => !Object.hasOwn(answers, id))) throw Error("Le questionnaire doit être complet et correspondre à cette session.");
  const results = arm.options.flatMap((source) => {
    const films = entries.filter(([, item]) => item.arm === source).map(([id, { title }]) => ({ title, ...answers[id] }));
    if (!films.length) return [];
    const unseen = films.filter(({ vote }) => vote !== "deja_vu");
    const interested = unseen.filter(({ vote }) => vote === "envie").length;
    const unknown = unseen.filter((film) => film.unknown);
    const unknownInterested = unknown.filter(({ vote }) => vote === "envie").length;
    return [{ source, films, unseen: unseen.length, interested, unknown: unknown.length, unknownInterested, interestRate: unseen.length ? interested / unseen.length : null }];
  });
  return { ...response, results };
}

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
export async function renderDiscoveryBallot(ballot: ReturnType<typeof prepareDiscoveryBallot>, poster: (path?: string) => Promise<string | undefined>) {
  const cards = await Promise.all(ballot.cards.map(async ({ id, film }, index) => {
    const image = await poster(film.poster);
    return `<article>${image ? `<img alt="" src="${escape(image)}">` : ""}
      <h2>${escape(film.title)} <small>${film.year ?? ""}</small></h2>
      ${film.directors.length ? `<p>Réalisation · ${escape(film.directors.join(", "))}</p>` : ""}
      <p>${escape(film.synopsis || "Synopsis indisponible.")}</p>
      <fieldset><legend>Ton avis sur ce film</legend>${Object.entries(voteLabels).map(([key, label]) =>
        `<label><input type="radio" name="${id}" value="${key}" required> ${label}</label>`).join("")}</fieldset>
      <label><input type="checkbox" name="unknown" value="${id}"> Je ne connaissais pas ce film</label>
      <span class="position">${index + 1} / ${ballot.cards.length}</span></article>`;
  }));
  return `<!DOCTYPE html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
  <title>After Dark — Sélection à l’aveugle</title>
  <style>
    :root{color-scheme:dark}body{margin:2rem auto;padding:0 1rem;max-width:48rem;background:#15110e;color:#f4e6cf;font:16px/1.5 system-ui}
    h1,h2{line-height:1.125}h1{font-size:2.4rem;color:#ffb17c} h2{margin:.2rem 0 .65rem}
    h2 small,.position{font-size:.9rem;color:#cfbb9c;font-weight:normal}article{border-top:1px solid #785745;padding:1rem 0;display:flow-root}
    img{width:5rem;max-width:25%;float:right;margin:0 0 .8rem .8rem}fieldset{border:0;padding:0;margin:.5rem 0;clear:both}
    legend{font-weight:600}label{display:inline-block;margin:.3rem .6rem .3rem 0}button{background:#ffb17c;color:#16110e;border:0;padding:.8rem;font-weight:bold;cursor:pointer}
    :focus-visible{outline:2px solid #ffb17c;outline-offset:4px} .closing{border-top:1px solid #785745;padding:1rem 0}select{font:inherit}
  </style>
  <main><h1>Sélection à l’aveugle</h1><p>Pour chaque film, indique si tu aurais envie de le voir. Si tu l’as déjà vu, choisis « Déjà vu ».</p>
  ${cards.length ? `<form id="ballot">${cards.join("")}<div class="closing">
    <p><label>Diversité ressentie <select name="diversity" required><option value="">Choisir</option><option>faible</option><option>moyenne</option><option>forte</option></select></label></p>
    <p><label>Reconnais-tu des propositions d’anciennes sélections ? <select name="repetition" required><option value="">Choisir</option><option>non</option><option>oui</option><option>incertain</option></select></label></p>
    <button>Télécharger mes réponses</button><p id="status" role="status"></p></div></form>` : "<p>Les sélections comparées ont trop peu de différences pour constituer un questionnaire équilibré.</p>"}
  </main><script>
    document.getElementById('ballot')?.addEventListener('submit', (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const unknown = new Set(data.getAll("unknown"));
      data.delete("unknown");
      const {diversity, repetition, ...votes} = Object.fromEntries(data);
      const answers = Object.fromEntries(Object.entries(votes).map(([id, vote]) => [id, {vote,unknown:unknown.has(id)}]));
      const blob = new Blob([JSON.stringify({session:"${ballot.manifest.session}",answers,diversity,repetition},null,2)],{type:"application/json"});
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href=url; link.download="reponses-after-dark.json"; link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      document.getElementById("status").textContent="Réponses prêtes. Conserve le fichier téléchargé pour le bilan.";
    });
  </script></html>`;
}
