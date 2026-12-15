import "../../arktype.config.ts";
import { type } from "arktype";

/** `projects/hidden`, as `projects.hide` writes it. */
export const HiddenProjects = type("object")
  .narrow((o) => !Array.isArray(o))
  .and({ rev: "number.integer >= 0", projectIDs: "string[]" })
  .pipe((h) => ({ projectIDs: h.projectIDs, rev: h.rev }));
