import type { SessionInfo } from "@opencode/client";
import { ArkErrors } from "arktype/runtime";
import { AnnotationOwner, StoredAnnotation } from "#aot/src/annotations/annotations.schema.js";
import { AnnotationError } from "./policy";

export interface Annotation {
  v: 1;
  sessionID: string;
  rev: number;
  sideChats?: string[];
  unread?: { at: number };
}

type AnnotationSession = Pick<SessionInfo, "id" | "metadata">;

/**
 * The session's own annotation. A record copied from a parent or fork source names another owner,
 * so children and forks stay unannotated until marked themselves.
 */
export function readAnnotation(session: AnnotationSession): Annotation | undefined {
  const value = session.metadata?.["opencode-improved"];
  if (!AnnotationOwner.allows(value) || value.sessionID !== session.id) return undefined;
  const stored = StoredAnnotation(value);
  if (stored instanceof ArkErrors) throw new AnnotationError("invalid_annotation");
  return { v: 1, sessionID: session.id, ...stored };
}

/** A malformed owner's metadata must not hide other owners from context lookup. */
export function readSideChats(session: AnnotationSession | undefined): string[] {
  try {
    return (session && readAnnotation(session)?.sideChats) ?? [];
  } catch (error) {
    if (error instanceof AnnotationError && error.code === "invalid_annotation") return [];
    throw error;
  }
}
