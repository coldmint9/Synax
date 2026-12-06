import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { SettingsFrame } from './SettingsFrame'

describe('settings navigation', () => {
  it('exposes a single MCP menu and the remaining service menus', () => {
    render(
      <SettingsFrame section="general" onSelect={vi.fn()}>
        <div />
      </SettingsFrame>,
    )
    
    expect(screen.getAllByRole('button', { name: 'MCP' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /MCP 服务器|MCP servers/ })).toBeNull()
    expect(screen.getByRole('button', { name: /电脑操作|Computer Use/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /GitLab 登录|GitLab sign-in/ })).toBeInTheDocument()
  })

  it('hides global-only service and MCP menus in project settings', () => {
    render(
      <SettingsFrame section="general" onSelect={vi.fn()} projectMode projectId="p1">
        <div />
      </SettingsFrame>,
    )
    expect(screen.queryByRole('button', { name: /电脑操作|Computer Use/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /GitLab 登录|GitLab sign-in/ })).toBeNull()
    
    expect(screen.queryByRole('button', { name: 'MCP' })).toBeNull()
  })

  it('renders an optional back control above the settings title', () => {
    render(
      <SettingsFrame
        section="general"
        onSelect={vi.fn()}
        back={<button type="button">返回</button>}
      >
        <div />
      </SettingsFrame>,
    )
    const navigation = screen.getByRole('navigation')
    expect(within(navigation).getByRole('button', { name: '返回' })).toBeInTheDocument()
  })

  it('reports the selected section through onSelect', async () => {
    const onSelect = vi.fn()
    render(
      <SettingsFrame section="general" onSelect={onSelect}>
        <div />
      </SettingsFrame>,
    )
    screen.getByRole('button', { name: 'MCP' }).click()
    expect(onSelect).toHaveBeenCalledWith('mcp')
  })

  it('pins the LLM provider menu in the frequently used group', async () => {
    const onSelect = vi.fn()
    render(
      <SettingsFrame section="general" onSelect={onSelect}>
        <div />
      </SettingsFrame>,
    )
    const entry = screen.getByRole('button', { name: /LLM 供应商|LLM Providers/ })
    entry.click()
    expect(onSelect).toHaveBeenCalledWith('llmProviders')
  })

  it('hides the pinned LLM provider menu in project settings', () => {
    render(
      <SettingsFrame section="general" onSelect={vi.fn()} projectMode projectId="p1">
        <div />
      </SettingsFrame>,
    )
    expect(screen.queryByRole('button', { name: /LLM 供应商|LLM Providers/ })).toBeNull()
  })
})
