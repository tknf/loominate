import detail from "./templates/detail.loom";
import list from "./templates/list.loom";
import top from "./templates/top.loom";
import { createCases, measure } from "./cases.ts";
export default {
  fetch: (): Response => {
    const c = createCases({ list, detail, top }).find((x) => x.name === "detail");
    if (c === undefined) throw new Error("x");
    return Response.json({
      loom: measure(c.loominate).mean * 1000,
      liquid: measure(c.liquid).mean * 1000,
    });
  },
};
