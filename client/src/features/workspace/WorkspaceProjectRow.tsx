import type { ReactNode } from 'react'
import { FolderCode } from 'lucide-react'
import { useWorkspaceCopy } from './workspaceCopy'
import { getProjectThemeColor } from '../agent-workspace/projectThemeColor'
import './workspaceProjects.css'

export function WorkspaceProjectRow({
  name,
  path,
  projectId,
  missing,
  children
}: {
  name: string
  path: string
  projectId?: string
  missing?: boolean
  children?: ReactNode
}) {
  const c = useWorkspaceCopy()
  const projectColor = getProjectThemeColor(projectId)
  return (
    <div
      className="workspace-project-row"
      data-missing={missing || undefined}
      role="listitem"
    >
      <span className="workspace-project-icon" data-project-color={projectColor}>
        <FolderCode size={18} strokeWidth={1.5} />
      </span>
      <div className="workspace-project-text">
        <div className="workspace-project-name">
          <strong title={name}>{name}</strong>
        </div>
        <span title={path}>{path}</span>
        {missing && <span className="workspace-missing">{c.missing}</span>}
      </div>
      {children && <div className="workspace-project-actions">{children}</div>}
    </div>
  )
}
