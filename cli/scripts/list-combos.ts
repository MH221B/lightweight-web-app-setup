import { CI_COMBOS, NODE_CI_COMBOS } from "../src/scaffold.ts";

const node = process.argv[2] === "node";

console.log(JSON.stringify({ include: node ? NODE_CI_COMBOS : CI_COMBOS }));
