// The registered source set. Importing this module is the one registration point, so the jobs can
// list sources without knowing any of them. Adding a source is a register call here; importing the
// House module also registers its `committee_fit` eligibility rule.

import { registerSource } from "./contract.js";
import { comexNoticeSource } from "./comex-notices.js";
import { comexRegistrarSource } from "./comex-registrar.js";
import { cftcCotSource } from "./cftc-cot.js";
import { finraSource } from "./finra.js";
import { form4Source } from "./form4.js";
import { houseSource } from "./house-ptr.js";
import { occSource } from "./occ.js";

registerSource(form4Source);
registerSource(houseSource);
registerSource(finraSource);
registerSource(occSource);
registerSource(comexNoticeSource);
registerSource(comexRegistrarSource);
registerSource(cftcCotSource);

export { getSource, listSources } from "./contract.js";
