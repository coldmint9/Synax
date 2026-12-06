import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import { Check } from '@/shared/ui/icons'
import { useLocale } from '../../../shared/hooks/useLocale'

interface SaveIndicatorProps {
  saving: boolean
  saved: boolean
  error?: string | null
}

export function SaveIndicator({ saving, saved, error }: SaveIndicatorProps) {
  const { t } = useLocale()
  if (error) {
    return <span role="alert" className="text-[11px] text-destructive">{error}</span>
  }
  if (saving) {
    return <LoadingIcon size={12} className="text-muted-foreground" />
  }
  if (saved) {
    return (
      <span className="inline-flex items-center gap-0.5 text-[11px] text-success animate-fade-up">
        <Check size={11} />
        {t('commonSaved')}
      </span>
    )
  }
  return null
}
