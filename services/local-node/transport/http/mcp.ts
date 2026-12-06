import { resolveProjectWorkDir } from '../../modules/agent-runtime/tools/workspace.js'
import { Hono } from 'hono'
import { mcpExtensionSchema } from '../../modules/extensions/schemas.js'
import { mcpClientManager } from '../../infrastructure/mcp/mcp-client-manager.js'
import { effectiveMcpServers } from '../../infrastructure/mcp/effective-mcp-servers.js'
import { mergeMcpSecrets } from '../../infrastructure/mcp/mcp-secrets.js'
import type { McpServerConfig } from '../../infrastructure/runtime/config/config-types.js'

export const mcpRoutes = new Hono()

const mcpServerInputSchema = mcpExtensionSchema

mcpRoutes.post('/test', async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON body' }, 400)
  }
  const parsed = mcpServerInputSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ ok: false, error: 'MCP 配置无效', details: parsed.error.flatten() }, 400)
  }
  const config: McpServerConfig = parsed.data
  try {
    const projectId = c.req.query('projectId')
    
    
    const stored = effectiveMcpServers().find((server) => server.id === config.id)
    if (stored) {
      if (stored.builtin || stored.id.startsWith('builtin-')) {
        Object.assign(config, stored)
      } else {
        Object.assign(config, mergeMcpSecrets([config], [stored])[0])
      }
    }
    if (projectId && config.transport !== 'http' && !config.cwd) config.cwd = resolveProjectWorkDir(projectId)
    const result = await mcpClientManager.probe(config)
    return c.json(result, result.ok ? 200 : 400)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return c.json({ ok: false, tools: [], error: message }, 400)
  }
})
