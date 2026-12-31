// How a prompt goes out: a leading /command goes through the command route, `$skill`
// mentions go along as skill attachments, anything else is a plain prompt. A `#671` in it first gets its
// GitHub address beside it (hash-links.ts).
import type { HostStore } from "../../core";
import type { Submission } from "./draft";
import { forgetHashPicks, linkHashRefs } from "./hash-links";
import type { QueueFirst } from "./queue-first";
import { needsSkillCatalog, routeNativeSubmission } from "./logic/native-command";

/** The message Queue first refuses a native command with. */
export const QUEUE_FIRST_COMMAND_ERROR = "Queue first is unavailable for commands. Use Steer or Queue.";

/** `admitFirst`: Queue first's admission (the prompt goes ahead of the queued ones; commands refuse). */
export async function submitRoutedPrompt(
  host: HostStore,
  directory: string | null,
  submission: Submission,
  options?: { signal: AbortSignal; admitFirst?: QueueFirst },
): Promise<unknown> {
  // The links go in before anything reads the text, so a skill's mention offsets are those of the text that is sent.
  const text = await linkHashRefs(host, submission.sessionID, submission.text).catch(() => submission.text);
  const sent = await submitLinked(host, directory, text === submission.text ? submission : { ...submission, text }, options);
  forgetHashPicks(submission.sessionID);
  return sent;
}

async function submitLinked(
  host: HostStore,
  directory: string | null,
  submission: Submission,
  options?: { signal: AbortSignal; admitFirst?: QueueFirst },
): Promise<unknown> {
  // The skill catalog is read only for a message with a `$word` to check.
  const skills = needsSkillCatalog(submission.text) ? await host.api.listSkills(directory ?? "", options?.signal) : [];
  const route = routeNativeSubmission(submission.text, skills);
  const sessionID = submission.sessionID;
  if (options?.admitFirst) {
    if (route.kind === "command") throw new Error(QUEUE_FIRST_COMMAND_ERROR);
    return options.admitFirst(
      { id: submission.id, sessionID, text: route.text, files: submission.files, ...(route.skills.length ? { skills: route.skills } : {}) },
      options,
    );
  }
  if (route.kind === "command")
    return host.runCommand(sessionID, {
      name: route.name,
      text: route.text,
      files: submission.files,
      skills: route.skills,
      delivery: submission.delivery,
    });
  if (route.skills.length)
    return host.sendPrompt(sessionID, {
      id: submission.id,
      text: route.text,
      files: submission.files,
      skills: route.skills,
      delivery: submission.delivery,
    });
  return host.sendPrompt(sessionID, { id: submission.id, text: submission.text, files: submission.files, delivery: submission.delivery });
}