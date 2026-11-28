import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { createServer } from "vite";

try {
  const { values } = parseArgs({ options: {
    sqlite: { type: "string" }, output: { type: "string" }, data: { type: "string" }, date: { type: "string" },
    criteria: { type: "string" }, sessions: { type: "string" }, categories: { type: "string" }, seed: { type: "string" },
    network: { type: "boolean" }, finish: { type: "string" },
  } });
  if (!values.output || (!values.finish && (!values.sqlite || !values.date))) {
    throw Error("Utilisation : npm run diagnose:personal-discovery -- --output <dossier privé> [--finish <réponses.json> | --sqlite <base> --date <AAAA-MM-JJ> [--network] [--data <configuration locale>] [--sessions <1-10>] [--categories <liste>] [--criteria <json>] [--seed <graine>]]");
  }
  const server = await createServer({ configFile: false, logLevel: "error", server: { middlewareMode: true, watch: null, hmr: false, ws: false } });
  try {
    const { writeDiscoveryExperiment, writeDiscoveryVotes } = await server.ssrLoadModule("/src/diagnostics/personal-discovery-report.ts");
    if (values.finish) await writeDiscoveryVotes(values.output, values.finish);
    else await writeDiscoveryExperiment({ ...values, data: values.data ?? dirname(values.sqlite), network: values.network ?? false,
      sessions: Number(values.sessions ?? 4), seed: values.seed ?? "pr39-v1",
      criteria: values.criteria ? JSON.parse(await readFile(values.criteria, "utf8")) : undefined,
    });
    console.log("Fichiers privés générés dans le dossier de sortie.");
  } finally {
    await server.close();
  }
} catch (error) {
  console.error(error.code ? "Impossible de lire ou d’écrire un fichier local." : error.message);
  process.exitCode = 1;
}
