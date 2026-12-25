import * as Loominate from "../src/index.ts";

// The page is one file without a module loader, so it reads the engine from a global.
Object.assign(globalThis, { Loominate });
