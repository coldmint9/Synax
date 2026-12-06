import { renderMermaidSVG } from 'beautiful-mermaid'

const SUPPORTED_RE = /^(graph|flowchart|sequenceDiagram|classDiagram|erDiagram|stateDiagram|xychart)/

type RenderResult =
  | { svg: string; width?: number; height?: number }
  | { error: string }
  | null


function readViewBoxSize(svg: string): { width?: number; height?: number } {
  const match = /viewBox="([^"]+)"/.exec(svg)
  if (!match) return {}
  const parts = match[1].trim().split(/[\s,]+/).map(Number)
  if (parts.length !== 4 || parts.some((value) => !Number.isFinite(value))) return {}
  const [, , width, height] = parts
  return {
    width: width > 0 ? width : undefined,
    height: height > 0 ? height : undefined,
  }
}

export function renderDiagram(code: string): RenderResult {
  const trimmed = code.trim()
  if (!SUPPORTED_RE.test(trimmed)) return null
  try {
    const svg = renderMermaidSVG(trimmed, {
      bg: 'var(--background)',
      fg: 'var(--foreground)',
      line: 'var(--ui-subtle)',
      accent: 'var(--ui-accent)',
      muted: 'var(--ui-subtle)',
      surface: 'var(--ui-panel-soft)',
      border: 'transparent',
      font: 'var(--font-interface)',
      transparent: true,
    })
    return { svg, ...readViewBoxSize(svg) }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}
