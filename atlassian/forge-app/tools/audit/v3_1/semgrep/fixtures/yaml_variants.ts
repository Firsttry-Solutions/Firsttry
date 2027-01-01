import jsy from "js-yaml";
import * as Y from "yaml";
import { load as parseYaml } from "js-yaml";
const legacy = require("yamljs");
declare const user: string;
// ruleid: ft-unsafe-yaml-load
jsy.load(user);
// ruleid: ft-unsafe-yaml-load
Y.load(user);
// ruleid: ft-unsafe-yaml-load
parseYaml(user);
// ruleid: ft-unsafe-yaml-load
legacy.load(user);
// ruleid: ft-unsafe-yaml-load
require("js-yaml").load(user);
// ok: ft-unsafe-yaml-load
const store = { load(k: string) { return k; } }; store.load(user);
// ok: ft-unsafe-yaml-load
Y.parse(user);
async function dynYaml() {
  const m = await import("js-yaml");
  // ruleid: ft-unsafe-yaml-load
  m.load(user);
}
