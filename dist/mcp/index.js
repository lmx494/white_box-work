#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createWhiteboxMcpServer } from './server.js';
serveStdio(() => createWhiteboxMcpServer({
    workspaceRoot: process.env.WHITEBOX_WORKSPACE ?? process.cwd(),
}));
//# sourceMappingURL=index.js.map