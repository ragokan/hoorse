// Turning a project presentation write into the user-visible outcome: full success is quiet, a partial write
// names how many machines saved and which host refused, and zero eligible or written projects is an error toast.
import type { ProjectPresentationWriteResult } from "../../core/ext";
import { toast } from "../../ui";

export function reportProjectWrite(result: ProjectPresentationWriteResult, subject: "colour" | "image"): boolean {
  const hosts = result.hosts;
  if (hosts.length === 0) {
    toast.error(`Couldn't change the project ${subject}: no connected machine has this project.`);
    return false;
  }
  const writtenProjects = hosts.reduce((total, host) => total + host.written.length, 0);
  const rejected = hosts.filter((host) => host.failed.length > 0 || host.notLoaded);
  if (writtenProjects === 0) {
    const labels = rejected.map((host) => host.label).join(", ");
    toast.error(`Couldn't change the project ${subject}: ${labels || "the machines"} didn't accept it.`);
    return false;
  }
  if (rejected.length === 0) return true;
  const saved = hosts.filter((host) => host.failed.length === 0 && !host.notLoaded).length;
  const labels = rejected.map((host) => host.label).join(", ");
  toast.show(`Saved on ${saved} of ${hosts.length} machines; ${labels} didn't accept it`, { variant: "warning" });
  return true;
}
