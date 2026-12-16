import { createHash, timingSafeEqual } from 'node:crypto';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context.js';
import { ApiError } from '../errors.js';
import { FileService } from '../files.js';
import { createMcpServer } from '../mcp/tools.js';

export async function mcpRoutes(app: FastifyInstance, { config, manager }: AppContext) {
  const digest = config.mcpTokenSha256 && Buffer.from(config.mcpTokenSha256, 'hex');
  const files = new FileService(config.dataDir, config.mcUid, config.mcGid, false);

  // MCP has its own credentials. It never accepts a browser session or grants access to /api.
  app.route({
    method: ['POST', 'GET', 'DELETE'],
    url: '/mcp',
    bodyLimit: 32 * 1024,
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    async onRequest(request, reply) {
      reply.header('Cache-Control', 'no-store');
      if (!digest) throw new ApiError(404, 'not_found', 'MCP is disabled');
      if (request.headers.origin !== undefined) throw new ApiError(403, 'bad_origin', 'Browser requests are not supported');
      const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
      if (!token || !timingSafeEqual(digest, createHash('sha256').update(token).digest())) {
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
      const server = createMcpServer(manager, files);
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
