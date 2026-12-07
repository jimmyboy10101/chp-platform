#!/usr/bin/env node
// @ts-check
// chp-mcp: the Citizen Hosting Pipeline MCP server over stdio.

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from '../src/mcp.js';

const server = createServer();
await server.connect(new StdioServerTransport());
