// Where structural search's ast-grep loads from (FE-151, FE-152).
//
// `appNatives` is `../main/native`'s loader. It resolves from the bundle's
// own folder, so main finds `dist/electron/node_modules`, unpacked from the
// asar when packaged. Without ast-grep, structural search says it is
// unavailable.
//
// NOTE: The TS kit that also ran here for `lwk` and the lanework-kit MCP
// server is gone (FE-161); only the app's own structural search
// (`../main/structural-search.ts`) uses this folder now.
import {
  type AstGrepModule,
  loadAstGrep,
  loadedAstGrepLangs,
} from "../main/native";

export interface KitNatives {
  /** ast-grep, with its dynamic languages registered; null when missing. */
  astGrep: () => AstGrepModule | null;
  /** The dynamic languages {@link KitNatives.astGrep} registered. */
  astGrepLangs: () => readonly string[];
}

export const appNatives: KitNatives = {
  astGrep: loadAstGrep,
  astGrepLangs: loadedAstGrepLangs,
};
