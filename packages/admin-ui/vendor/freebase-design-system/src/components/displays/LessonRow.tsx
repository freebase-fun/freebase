import { Icon } from '../primitives/Icon'
import styles from './LessonRow.module.css'

const TYPE_ICON_NAME: Record<'video' | 'audio' | 'article' | 'exercise', string> = {
  video: 'film',
  audio: 'headphones',
  article: 'file-text',
  exercise: 'edit-3',
}

export interface LessonRowProps {
  title: string
  type?: 'video' | 'audio' | 'article' | 'exercise'
  duration: string
  completed?: boolean
  active?: boolean
  index?: number
  isCurrent?: boolean
  isLocked?: boolean
  subtitle?: string
  onClick?: () => void
}

export function LessonRow({
  title,
  type = 'video',
  duration,
  completed = false,
  active = false,
  index,
  isCurrent = false,
  isLocked = false,
  subtitle,
  onClick,
}: LessonRowProps) {
  const rowCls = [
    styles.row,
    active && styles.active,
    isCurrent && styles.current,
    completed && styles.completed,
    isLocked && styles.locked,
  ]
    .filter(Boolean)
    .join(' ')

  const checkCls = [styles.check, completed && styles.checkVisible]
    .filter(Boolean)
    .join(' ')

  const stateIcon = completed
    ? <Icon name="check" size={18} color="var(--semantic-success)" />
    : isCurrent
      ? <Icon name="play" size={18} color="var(--semantic-primary)" />
      : isLocked
        ? <Icon name="lock" size={18} color="var(--fg-subdued)" />
        : <Icon name={TYPE_ICON_NAME[type]} size={18} />

  const handleClick = () => {
    if (!isLocked && onClick) onClick()
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !isLocked && onClick) onClick()
  }

  return (
    <div
      className={rowCls}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick && !isLocked ? 0 : undefined}
      data-active={active || undefined}
    >
      <span className={styles.typeIcon} aria-hidden>
        {stateIcon}
      </span>
      <div className={styles.body}>
        <span className={styles.title}>
          {index != null && (
            <span className={styles.index}>{String(index).padStart(2, '0')}</span>
          )}
          {title}
        </span>
        <span className={styles.meta}>
          <span className={styles.duration}>{duration}</span>
          {subtitle && <span className={styles.subtitleMeta}>{subtitle}</span>}
        </span>
      </div>
      {!completed && !isLocked && onClick && (
        <span className={styles.chevron} aria-hidden>
          <Icon name="chevron-right" size={16} color="var(--fg-subdued)" />
        </span>
      )}
      {completed && (
        <span className={checkCls} aria-hidden={!completed}>
          <Icon name="check" size={16} color="var(--semantic-success)" />
        </span>
      )}
    </div>
  )
}
