import { McpServer, type AuthInfo, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { SCOPES } from '../config.js';
import {
  createEventDraft,
  createInputShape,
  publicationInputShape,
  requestPublication,
  searchCalendar,
  searchInputShape,
  ToolFailure,
  updateEventDraft,
  updateInputShape,
  type ToolContext,
} from './calendar.js';

export interface ToolEnvironment {
  /** Opens the Firestore session for this request's principal. */
  context(authInfo: AuthInfo): Promise<ToolContext>;
  resourceMetadataUrl: string;
  onPermissionDenied?(authInfo: AuthInfo): Promise<void>;
}

const oauth = (scopes: string[]) => ({ securitySchemes: [{ type: 'oauth2', scopes }] });

function ok(data: unknown): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    structuredContent: data as Record<string, unknown>,
  };
}

function failure(error: ToolFailure, env: ToolEnvironment): CallToolResult {
  const result: CallToolResult = {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error: error.code, message: error.message, details: error.details ?? null }) }],
  };
  if (error.code === 'insufficient_scope') {
    // ChatGPT shows its reconnect prompt when a tool error carries this challenge.
    result._meta = {
      'mcp/www_authenticate': [
        `Bearer resource_metadata="${env.resourceMetadataUrl}", error="insufficient_scope", error_description="${error.message.replace(/"/g, "'")}"`,
      ],
    };
  }
  return result;
}

/**
 * The calendar tools. Each request builds a fresh server bound to that request's verified token,
 * so nothing about one member's session can leak into another request.
 */
export function buildMcpServer(authInfo: AuthInfo | undefined, env: ToolEnvironment): McpServer {
  const server = new McpServer(
    { name: '1907-fyi-calendar', title: '1907.fyi calendar', version: '0.1.0' },
    {
      instructions:
        'Tools for the 1907.fyi lodge calendar. Use only dates, times, schedules and locations the member or the source states; never guess or fill gaps. Ask when something is missing. ChatGPT can create and edit drafts and request a publication review. It cannot publish, cancel, delete or change published events. Do not create anything about elections, candidates, nominations or campaigns.',
    },
  );

  const run = <T,>(work: (ctx: ToolContext, args: T) => Promise<unknown>) => async (args: T): Promise<CallToolResult> => {
    if (!authInfo) return failure(new ToolFailure('insufficient_scope', 'Connect your 1907.fyi account first.'), env);
    try {
      return ok(await work(await env.context(authInfo), args));
    } catch (error) {
      if (error instanceof ToolFailure) {
        if (error.code === 'permission_denied') await env.onPermissionDenied?.(authInfo);
        return failure(error, env);
      }
      if (error instanceof z.ZodError) {
        return failure(new ToolFailure('invalid_input', error.issues.map((issue) => issue.message).join('; ')), env);
      }
      console.error('tool failed', error instanceof Error ? error.message : error);
      return { isError: true, content: [{ type: 'text', text: 'The calendar could not be reached. Try again shortly.' }] };
    }
  };

  server.registerTool(
    'search_calendar',
    {
      title: 'Search the lodge calendar',
      description:
        'Find calendar events in a date range. Returns published and cancelled events, and drafts when includeDrafts is true. Each draft includes the version needed to edit it.',
      inputSchema: z.object(searchInputShape),
      annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      _meta: oauth([SCOPES.read]),
    },
    run(searchCalendar),
  );

  server.registerTool(
    'create_event_draft',
    {
      title: 'Create a calendar draft',
      description:
        'Save a new private draft on the 1907.fyi calendar for a website editor to review. Include only details the member or source states. Leave times empty when unknown, and set a repeating schedule only when it is stated with an end date. Returns possible duplicates instead of saving when a similar event exists on that date.',
      inputSchema: z.object(createInputShape),
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      _meta: oauth([SCOPES.draft]),
    },
    run(createEventDraft),
  );

  server.registerTool(
    'update_event_draft',
    {
      title: 'Edit a calendar draft',
      description:
        'Change fields on an existing draft. Requires the version from search_calendar or the last change; refuses if someone edited the draft since. Published and cancelled events cannot be changed here.',
      inputSchema: z.object(updateInputShape),
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      _meta: oauth([SCOPES.draft]),
    },
    run(updateEventDraft),
  );

  server.registerTool(
    'request_publication',
    {
      title: 'Request publication review',
      description:
        'Mark a draft as ready for a website editor and return the review link and what still needs checking. This does not publish; only a website editor can.',
      inputSchema: z.object(publicationInputShape),
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true },
      _meta: oauth([SCOPES.draft]),
    },
    run(requestPublication),
  );

  return server;
}
