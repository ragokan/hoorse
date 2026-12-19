import type { SessionHop } from "./state.js";
import { ArkErrors } from "arktype/runtime";
import {
  AttentionId,
  AttentionOwner,
  NoticeField,
  NoticeOption,
  PendingNotice,
  QuestionIdentity as QuestionIdentityShape,
} from "#aot/src/delegation/delegation.schema.js";

export { MAX_ID } from "#aot/src/delegation/delegation.schema.js";

export interface QuestionIdentity {
  formID: string;
  requestHostID: string;
  requestSessionID: string;
}

export interface PendingAttention {
  kind: "permission" | "question";
  hostID: string;
  sessionID: string;
  requestID: string;
  title: string;
  action?: string;
  message?: string;
  resources?: string[];
  sessionTitle?: string;
  humanOnly?: boolean;
  fields?: AttentionField[];
  /** True when any detail string, field, option or byte was omitted or shortened. */
  detailsTruncated?: boolean;
}

export interface AttentionField {
  key: string;
  type: string;
  title?: string;
  description?: string;
  required?: boolean;
  custom?: boolean;
  options?: { value: string; label: string; description?: string }[];
}

export const MAX_NOTICES = 128;
export const MAX_TEXT = 200;
export const MAX_DETAILS = 8_192;
const MAX_FIELDS = 16;
const MAX_FIELD_TEXT = 1_024;
const MAX_OPTIONS = 24;
const MAX_OPTION_LABEL = 256;
const MAX_OPTION_DESCRIPTION = 512;
const MAX_MESSAGE = 1_024;
const MAX_RESOURCES = 8;
const MAX_RESOURCE = 512;

export function validID(value: unknown): value is string {
  return AttentionId.allows(value);
}

/** Extra receipt fields are allowed; an incomplete identity never authorizes cleanup. */
export function questionIdentity(value: unknown): QuestionIdentity | undefined {
  const identity = QuestionIdentityShape(value);
  return identity instanceof ArkErrors ? undefined : identity;
}

export function questionSuffix(identity: QuestionIdentity) {
  return (
    [identity.requestHostID, identity.requestSessionID, identity.formID]
      // JSON preserves lone UTF-16 surrogates without conflating them with literal escape text.
      .map((id) => encodeURIComponent(JSON.stringify(id).slice(1, -1)))
      .join("/")
  );
}

interface Truncation {
  value: boolean;
}

/** Display text only; the caller is told when anything was shortened. Never splits a surrogate pair. */
function clip(value: string, max: number, truncation?: Truncation) {
  if (value.length <= max) return value;
  if (truncation) truncation.value = true;
  const high = value.charCodeAt(max - 1);
  return value.slice(0, high >= 0xd800 && high <= 0xdbff ? max - 1 : max);
}

/** The budget is the wire size of the JSON a parent receives, in UTF-8 bytes. */
function detailBytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/**
 * Reply identities (field keys, types, option values) are never shortened: a clipped key would
 * look exact yet fail or answer the wrong field, so such a field or option is omitted instead.
 * Any omission or shortening is reported through `truncated`.
 */
export function boundedFields(
  value: unknown,
): { fields: AttentionField[]; truncated: boolean } | undefined {
  if (!Array.isArray(value)) return undefined;
  const truncation: Truncation = { value: value.length > MAX_FIELDS };
  const fields: AttentionField[] = [];
  for (const candidate of value.slice(0, MAX_FIELDS)) {
    if (!NoticeField.allows(candidate)) {
      truncation.value = true;
      continue;
    }
    const item = candidate as Record<string, unknown> & { key: string; type: string };
    const field: AttentionField = { key: item.key, type: item.type };
    for (const key of ["title", "description"] as const)
      if (typeof item[key] === "string") field[key] = clip(item[key], MAX_FIELD_TEXT, truncation);
    for (const key of ["required", "custom"] as const)
      if (typeof item[key] === "boolean") field[key] = item[key];
    if (Array.isArray(item.options)) {
      field.options = [];
      if (item.options.length > MAX_OPTIONS) truncation.value = true;
      for (const optionValue of item.options.slice(0, MAX_OPTIONS)) {
        if (!NoticeOption.allows(optionValue)) {
          truncation.value = true;
          continue;
        }
        const option = optionValue as Record<string, unknown> & { value: string; label: string };
        field.options.push({
          value: option.value,
          label: clip(option.label, MAX_OPTION_LABEL, truncation),
          ...(typeof option.description === "string"
            ? { description: clip(option.description, MAX_OPTION_DESCRIPTION, truncation) }
            : {}),
        });
        if (detailBytes([...fields, field]) > MAX_DETAILS) {
          field.options.pop();
          truncation.value = true;
          break;
        }
      }
    }
    if (detailBytes([...fields, field]) > MAX_DETAILS) {
      truncation.value = true;
      break;
    }
    fields.push(field);
  }
  return { fields, truncated: truncation.value };
}

/** Bound native form and permission strings and counts before they reach a parent's inbox. */
export function pendingAttention(value: unknown): PendingAttention[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(validPendingAttention)
    .slice(0, MAX_NOTICES)
    .map((item) => {
      const truncation: Truncation = { value: item.detailsTruncated === true };
      const bounded: PendingAttention = {
        kind: item.kind,
        hostID: item.hostID,
        sessionID: item.sessionID,
        requestID: item.requestID,
        title: clip(item.title, MAX_TEXT, truncation),
      };
      if (item.action !== undefined) bounded.action = clip(item.action, MAX_TEXT, truncation);
      if (typeof item.message === "string")
        bounded.message = clip(item.message, MAX_MESSAGE, truncation);
      if (Array.isArray(item.resources)) {
        const resources = item.resources.filter(
          (resource): resource is string => typeof resource === "string",
        );
        if (resources.length !== item.resources.length || resources.length > MAX_RESOURCES)
          truncation.value = true;
        bounded.resources = resources
          .slice(0, MAX_RESOURCES)
          .map((resource) => clip(resource, MAX_RESOURCE, truncation));
      }
      if (typeof item.sessionTitle === "string")
        bounded.sessionTitle = clip(item.sessionTitle, MAX_TEXT);
      if (typeof item.humanOnly === "boolean") bounded.humanOnly = item.humanOnly;
      const detail = boundedFields(item.fields);
      if (detail !== undefined) {
        bounded.fields = detail.fields;
        if (detail.truncated) truncation.value = true;
      }
      if (truncation.value) bounded.detailsTruncated = true;
      return bounded;
    });
}

function validPendingAttention(value: unknown): value is PendingAttention {
  return PendingNotice.allows(value);
}

export function ownerKey(owner: SessionHop) {
  return JSON.stringify([owner.hostID, owner.sessionID]);
}

/** Completeness is observation-local proof, and must survive every wire/count validation bound. */
export function boundedAttention(value: unknown, proof: unknown) {
  const pendingInput = pendingAttention(value);
  const owners = new Map<string, SessionHop>();
  let omitted: OverflowIdentity | undefined;
  if (Array.isArray(proof)) {
    for (const candidate of proof) {
      if (!AttentionOwner.allows(candidate)) {
        owners.clear();
        break;
      }
      const owner = candidate;
      if (owners.size < MAX_NOTICES)
        owners.set(ownerKey({ hostID: owner.hostID, sessionID: owner.sessionID }), {
          hostID: owner.hostID,
          sessionID: owner.sessionID,
        });
    }
  }
  if (!Array.isArray(value)) owners.clear();
  else {
    let accepted = 0;
    for (const candidate of value) {
      const valid = validPendingAttention(candidate);
      if (valid && accepted++ < MAX_NOTICES) continue;
      if (valid && omitted === undefined) omitted = overflowIdentity(candidate);
      if (!AttentionOwner.allows(candidate)) {
        owners.clear();
        break;
      }
      owners.delete(ownerKey({ hostID: candidate.hostID, sessionID: candidate.sessionID }));
    }
  }
  return {
    pendingInput,
    attentionCompleteOwners: [...owners.values()],
    complete: Array.isArray(value) && pendingInput.length === value.length,
    attentionLimited: Array.isArray(value) && pendingInput.length !== value.length,
    omitted,
  };
}

export interface OverflowIdentity {
  kind: "question" | "permission";
  hostID: string;
  sessionID: string;
  requestID: string;
}

export function overflowIdentity(input: OverflowIdentity): OverflowIdentity {
  return {
    kind: input.kind,
    hostID: input.hostID,
    sessionID: input.sessionID,
    requestID: input.requestID,
  };
}
