import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { ApiError } from '../errors.js';
import { FileService } from '../files.js';
import { keyName, McpKeys } from '../mcp/keys.js';
import { CommandReports } from '../mcp/reports.js';
import { createMcpServer } from '../mcp/tools.js';

const params = z.object({ id: z.string().min(1).max(64) });
const createBody = z.strictObject({ name: keyName });
const updateBody = z.strictObject({ permission: z.enum(['console', 'logs', 'commands']), enabled: z.boolean() });

export async function mcpRoutes(app: FastifyInstance, { config, manager, files: panelFiles }: AppContext, reportFetch?: typeof fetch) {
  const keys = new McpKeys(config, panelFiles);
  const reports = new CommandReports(reportFetch);
  await keys.load();
  const files = new FileService(config.dataDir, config.mcUid, config.mcGid, false);

  // These routes use the panel session. Only the creation response contains a usable key.
  app.get('/api/mcp/keys', async (_, reply) => {
    reply.header('Cache-Control', 'no-store');
    return keys.list();
  });
  app.post('/api/mcp/keys', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { name } = createBody.parse(request.body);
    return keys.create(name);
  });
  app.put('/api/mcp/keys/:id', async request => {
    const { id } = params.parse(request.params);
    const { permission, enabled } = updateBody.parse(request.body);
    return keys.update(id, permission, enabled);
  });
  app.delete('/api/mcp/keys/:id', async request => keys.revoke(params.parse(request.params).id));

  function authenticate(authorization?: string) {
    const token = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
    return token ? keys.authenticate(token) : undefined;
  }

  // MCP has its own credentials. It never accepts a browser session or grants access to /api.
  app.route({
    method: ['POST', 'GET', 'DELETE'],
    url: '/mcp',
    bodyLimit: 32 * 1024,
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    async onRequest(request, reply) {
      reply.header('Cache-Control', 'no-store');
      if (!keys.enabled) throw new ApiError(404, 'not_found', 'MCP is disabled');
      if (request.headers.origin !== undefined) throw new ApiError(403, 'bad_origin', 'Browser requests are not supported');
      if (!authenticate(request.headers.authorization)) {
        reply.header('WWW-Authenticate', 'Bearer realm="maicra"');
        throw new ApiError(401, 'unauthorized', 'A valid MCP token is required');
      }
      if (request.method !== 'POST') {
        reply.header('Allow', 'POST');
        throw new ApiError(405, 'method_not_allowed', 'Use POST for stateless MCP requests');
      }
    },
    async handler(request, reply) {
      if (Array.isArray(request.body)) throw new ApiError(400, 'invalid_request', 'Send one MCP message per request');
      // The key may have been revoked or downgraded while the request body was arriving.
      const key = authenticate(request.headers.authorization);
      if (!key) throw new ApiError(401, 'unauthorized', 'A valid MCP token is required');
      const server = createMcpServer(manager, files, key, reports);
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
      const headers = new Headers();
      for (const key of ['accept', 'content-type', 'mcp-protocol-version']) {
        const value = request.headers[key];
        if (typeof value === 'string') headers.set(key, value);
      }
      try {
        await server.connect(transport);
        const message = new Request('http://localhost/mcp', { method: 'POST', headers });
        const response = await transport.handleRequest(message, { parsedBody: request.body });
        reply.code(response.status);
        response.headers.forEach((value, key) => reply.header(key, value));
        return reply.send(await response.text());
      } finally {
        await server.close();
      }
    },
  });
}
