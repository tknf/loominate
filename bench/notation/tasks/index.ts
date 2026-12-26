import type { NotationTask } from "../types.ts";
import { DATA_FORMAT_TASKS } from "./data-formats.ts";
import { HTML_ADVANCED_TASKS } from "./html-advanced.ts";
import { HTML_CORE_TASKS } from "./html-core.ts";

export const NOTATION_TASKS: readonly NotationTask[] = [
  ...HTML_CORE_TASKS,
  ...HTML_ADVANCED_TASKS,
  ...DATA_FORMAT_TASKS,
];
