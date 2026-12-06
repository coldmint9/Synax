
export interface McpManifestTool {
  name: string;
  summary: string;
  readOnly?: true;
}


export interface ShippedMcpManifest {
  
  revision: number;
  tools: readonly McpManifestTool[];
}
