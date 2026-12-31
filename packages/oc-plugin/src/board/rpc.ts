// The Board's methods. Their inputs and answers are typed by ./shared.ts; OpenCode checks the inputs.
import { answer, input } from "../runtime/rpc";
import {
  BOARD,
  type BoardAssign,
  type BoardAvatarsRequest,
  type BoardAvatarsResponse,
  type BoardFoldersRequest,
  type BoardFoldersResponse,
  type BoardItemRequest,
  type BoardItemResponse,
  type BoardLink,
  type BoardMineRequest,
  type BoardMineResponse,
  type BoardProjectRequest,
  type BoardProjectResponse,
  type BoardSourcesResponse,
  type BoardSourcesSetRequest,
  type BoardStatusSet,
  type BoardSubscribe,
  type BoardWriteResult,
} from "./shared";

const text = { type: "string" } as const;
const name = { type: "string", minLength: 1 } as const;
const ref = { type: "string", minLength: 1, maxLength: 300 } as const;
const filterValues = { type: "array", maxItems: 100, items: text } as const;

const errors = {
  "board.policy": {
    type: "object",
    additionalProperties: false,
    required: ["code"],
    properties: { code: name },
  },
} as const;

export const boardMethods = {
  "board.mine": {
    input: input<BoardMineRequest>({
      type: "object",
      additionalProperties: false,
      required: ["since"],
      properties: { since: { type: "number", minimum: 0 } },
    }),
    output: answer<BoardMineResponse>(),
    errors,
  },
  "board.project": {
    input: input<BoardProjectRequest>({
      type: "object",
      additionalProperties: false,
      required: ["project"],
      properties: {
        project: ref,
        expand: { type: "string", maxLength: 100 },
        filter: {
          type: "object",
          additionalProperties: false,
          properties: {
            text: { type: "string", maxLength: 500 },
            labels: filterValues,
            assignees: filterValues,
          },
        },
      },
    }),
    output: answer<BoardProjectResponse>(),
    errors,
  },
  "board.item": {
    input: input<BoardItemRequest>({
      type: "object",
      additionalProperties: false,
      required: ["ref"],
      properties: { ref },
    }),
    output: answer<BoardItemResponse>(),
    errors,
  },
  "board.folders": {
    input: input<BoardFoldersRequest>({
      type: "object",
      additionalProperties: false,
      required: ["folders"],
      properties: { folders: { type: "array", maxItems: BOARD.maxFolders, items: name } },
    }),
    output: answer<BoardFoldersResponse>(),
    errors,
  },
  "board.sources.get": {
    input: { type: "object", additionalProperties: false, properties: {} },
    output: answer<BoardSourcesResponse>(),
    errors,
  },
  "board.sources.set": {
    input: input<BoardSourcesSetRequest>({
      type: "object",
      additionalProperties: false,
      required: ["sources", "rev"],
      properties: {
        sources: {
          type: "object",
          additionalProperties: false,
          required: ["project", "mine"],
          properties: {
            project: { anyOf: [text, { type: "null" }] },
            mine: {
              type: "object",
              additionalProperties: false,
              required: ["assigned", "authored", "reviews"],
              properties: {
                assigned: { type: "boolean" },
                authored: { type: "boolean" },
                reviews: { type: "boolean" },
              },
            },
          },
        },
        rev: { type: "integer", minimum: 0 },
      },
    }),
    output: answer<BoardSourcesResponse>(),
    errors,
  },
  "board.status.set": {
    input: input<BoardStatusSet>({
      type: "object",
      additionalProperties: false,
      required: ["projectId", "itemId", "fieldId", "optionId"],
      properties: { projectId: name, itemId: name, fieldId: name, optionId: name },
    }),
    output: answer<BoardWriteResult>(),
    errors,
  },
  "board.assign": {
    input: input<BoardAssign>({
      type: "object",
      additionalProperties: false,
      required: ["ref"],
      properties: { ref },
    }),
    output: answer<BoardWriteResult>(),
    errors,
  },
  "board.subscribe": {
    input: input<BoardSubscribe>({
      type: "object",
      additionalProperties: false,
      required: ["ref", "on"],
      properties: { ref, on: { type: "boolean" } },
    }),
    output: answer<BoardWriteResult>(),
    errors,
  },
  "board.link": {
    input: input<BoardLink>({
      type: "object",
      additionalProperties: false,
      required: ["sessionID", "ref", "kind", "title"],
      properties: { sessionID: name, ref, kind: { enum: ["issue", "pr"] }, title: text },
    }),
    output: answer<BoardWriteResult>(),
    errors,
  },
  // A list over avatarsMax is refused `invalid_input` by the method.
  "board.avatars": {
    input: input<BoardAvatarsRequest>({
      type: "object",
      additionalProperties: false,
      required: ["logins"],
      properties: {
        logins: {
          type: "array",
          maxItems: 1000,
          items: { type: "string", minLength: 1, maxLength: 100 },
        },
      },
    }),
    output: answer<BoardAvatarsResponse>(),
    errors,
  },
} as const;
