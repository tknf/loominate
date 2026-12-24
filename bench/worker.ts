/**
 * A Worker that measures rendering speed on local workerd (`wrangler dev`). It responds with
 * the results of every case as JSON.
 */
import detail from "./templates/detail.loom";
import list from "./templates/list.loom";
import top from "./templates/top.loom";
import { runAll } from "./cases.ts";

export default {
  fetch: (): Response => Response.json(runAll({ list, detail, top })),
};
