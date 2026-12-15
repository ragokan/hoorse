// Who opened the Add project flow, and what happens once a folder is chosen: open / close, one request
// at a time (a new request restarts the flow); the default choice opens New session in the folder. The
// sidebar, the New session form and the Open project screen pass their own `onSelect` here instead of
// mounting a flow of their own.
import { signal } from "nsh";
import { navigate, showMobileAgent } from "../../app";

export interface OpenAddProjectInput {
  /** Start on this host's methods (the New session form passes its host). */
  preferredHostId?: string;
  /** What choosing a folder does (default: New session in it, as the Command Center's flow). */
  onSelect?: (hostId: string, directory: string) => void;
}

export interface AddProjectRequest extends OpenAddProjectInput {
  id: number;
}

let nextRequestId = 1;
const request = signal<AddProjectRequest | null>(null);

/** The open request (tracked); null while the flow is closed. */
export const addProjectRequest = () => request();

/** Opens the flow, or restarts it from its first page when it is open (useOpenAddProject). */
export function openAddProject(input: OpenAddProjectInput = {}): void {
  request.set({
    id: nextRequestId++,
    ...(input.preferredHostId ? { preferredHostId: input.preferredHostId } : {}),
    ...(input.onSelect ? { onSelect: input.onSelect } : {}),
  });
}

export function closeAddProject(): void {
  request.set(null);
}

/** New session in `directory` (buildNewSessionRoute(serverId, directory)). */
export function openNewSessionInFolder(hostId: string, directory: string): void {
  showMobileAgent();
  navigate({ kind: "new", hostId, folder: directory });
}
