// The registered source set. Importing this module is the one registration point, so the jobs can
// list sources without knowing any of them. Adding a source is a register call here.

import { registerSource } from "./contract.js";
import { form4Source } from "./form4.js";

registerSource(form4Source);

export { getSource, listSources } from "./contract.js";
