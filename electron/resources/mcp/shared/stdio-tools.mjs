import readline from 'node:readline';


const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
  '2024-10-07',
]);

export function serveTools(name, tools, errorCode) {
  const byName = new Map(tools.map(tool => [tool.name, tool]));
  function publicTool(tool) {
    return {
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: tool.annotations,
    };
  }

  function textResult(payload, structured) {
    return { content: [{ type: 'text', text: JSON.stringify(payload) }], isError: false, ...(structured ? { structuredContent: payload } : {}) };
  }

  function errorResult(error) {
    const code = error.code ?? errorCode;
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: 'text', text: JSON.stringify({ code, error: message, ...error.details }) }], isError: true };
  }

  function negotiateVersion(requested) {
    return typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.has(requested)
      ? requested
      : DEFAULT_PROTOCOL_VERSION;
  }

  function reply(id, result) {
    return id === undefined || id === null ? null : { jsonrpc: '2.0', id, result };
  }

  function fail(id, code, message) {
    return id === undefined || id === null ? null : { jsonrpc: '2.0', id, error: { code, message } };
  }

  async function callTool(id, params, signal) {
    const requested = typeof params.name === 'string' ? params.name : '';
    const tool = byName.get(requested);
    if (!tool) return fail(id, -32602, `未知工具：${requested}`);
    try {
      if (params.arguments !== undefined && (!params.arguments || typeof params.arguments !== 'object' || Array.isArray(params.arguments)))
        return fail(id, -32602, '工具参数必须是对象。');
      const args = params.arguments ?? {};
      const schema = tool.inputSchema;
      if (schema.additionalProperties === false && Object.keys(args).some(key => !Object.hasOwn(schema.properties, key)))
        return fail(id, -32602, '包含未知的工具参数。');
      if (schema.required?.some(key => !Object.hasOwn(args, key))) return fail(id, -32602, '缺少必需的工具参数。');
      signal.throwIfAborted();
      return reply(id, textResult(await tool.run(args, signal), tool.structured));
    } catch (error) {
      
      if (!error.code) diagnose(`工具 ${requested} 失败：${error?.stack ?? error}`);
      return reply(id, errorResult(error));
    }
  }

  async function dispatch(message, signal) {
    const { id, method } = message;
    if (id == null) return null;
    switch (method) {
      case 'initialize':
        return reply(id, {
          protocolVersion: negotiateVersion(message.params?.protocolVersion),
          capabilities: { tools: {} },
          serverInfo: { name, version: '1.0.0' },
        });
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        return reply(id, { tools: tools.map(publicTool) });
      case 'tools/call':
        return callTool(id, message.params ?? {}, signal);
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;
      default:
        
        return fail(id, -32601, `不支持的方法：${String(method)}`);
    }
  }

  function diagnose(message) {
    try {
      process.stderr.write(`[${name}] ${message}\n`);
    } catch {
      
    }
  }

  function parse(line) {
    try {
      const message = JSON.parse(line);
      return message && typeof message === 'object' && !Array.isArray(message) ? message : null;
    } catch {
      return null;
    }
  }

  const lines = readline.createInterface({ input: process.stdin, terminal: false });
  const pending = new Map();
  let chain = Promise.resolve();
  lines.on('line', raw => {
    const message = parse(raw);
    if (!message) return diagnose('忽略无法解析的输入行');
    if (message.method === 'notifications/cancelled' && message.id == null) {
      pending.get(message.params?.requestId)?.abort();
      return;
    }
    if (message.id == null) return;
    const controller = new AbortController();
    pending.set(message.id, controller);
    chain = chain.then(async () => {
      if (controller.signal.aborted) return;
      const response = await dispatch(message, controller.signal);
      if (response && !controller.signal.aborted) process.stdout.write(`${JSON.stringify(response)}\n`);
    }).catch(error => diagnose(`处理消息失败：${error.message}`))
      .finally(() => pending.delete(message.id));
  });
  lines.on('close', () => {
    for (const controller of pending.values()) controller.abort();
  });
}
