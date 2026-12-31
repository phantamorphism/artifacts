// Puts the examples into the server of npm start. With --if-empty, only when it has no documents.
import { artifacts } from "./dev.mjs";
import { addExamples } from "./examples.mjs";

if (process.argv.includes("--if-empty") && (await artifacts.list({ limit: 1 })).length) process.exit(0);
await addExamples(artifacts);
