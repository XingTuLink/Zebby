import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { MessagesSquare, Plus } from 'lucide-react'
import { api, ApiError } from '../lib/api.js'
import { PageHeader } from '../App.js'
import { Badge, Button, EmptyState, Field, Input, Modal } from '../components/ui.js'
import { cn } from '../components/ui.js'

export function RoomsPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)

  const roomsQuery = useQuery({ queryKey: ['rooms'], queryFn: api.listRooms })
  const personasQuery = useQuery({ queryKey: ['personas'], queryFn: api.listPersonas })

  const createMutation = useMutation({
    mutationFn: (input: { title: string; personaIds: string[] }) =>
      api.createRoom({ title: input.title, mode: 'free', personaIds: input.personaIds }),
    onSuccess: (detail) => {
      void queryClient.invalidateQueries({ queryKey: ['rooms'] })
      setCreating(false)
      navigate(`/rooms/${detail.room.id}`)
    },
  })

  return (
    <>
      <PageHeader
        title={t('rooms.title')}
        subtitle={t('rooms.subtitle')}
        action={
          <Button onClick={() => setCreating(true)}>
            <Plus size={16} strokeWidth={1.5} />
            {t('rooms.new')}
          </Button>
        }
      />

      {roomsQuery.isLoading ? (
        <p className="text-sm text-secondary">{t('common.loading')}</p>
      ) : roomsQuery.data && roomsQuery.data.rooms.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {roomsQuery.data.rooms.map((room) => (
            <button
              key={room.id}
              type="button"
              onClick={() => navigate(`/rooms/${room.id}`)}
              className="zb-card flex flex-col gap-2 p-4 text-left transition-transform duration-[180ms] ease-[var(--ease)] hover:-translate-y-0.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-[15px] font-medium">{room.title}</span>
                {room.status === 'open' ? (
                  <Badge tone="success">{t('rooms.statusOpen')}</Badge>
                ) : (
                  <Badge>{t('rooms.statusClosed')}</Badge>
                )}
              </div>
              <span className="text-xs text-tertiary">
                {new Date(room.createdAt).toLocaleString()}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={<MessagesSquare size={32} strokeWidth={1.25} />}
          text={t('rooms.empty')}
          action={
            <Button onClick={() => setCreating(true)}>
              <Plus size={16} strokeWidth={1.5} />
              {t('rooms.new')}
            </Button>
          }
        />
      )}

      <NewRoomModal
        open={creating}
        busy={createMutation.isPending}
        personas={personasQuery.data ?? []}
        onClose={() => setCreating(false)}
        onSubmit={(title, personaIds) => createMutation.mutate({ title, personaIds })}
        errorKey={
          createMutation.error instanceof ApiError ? createMutation.error.messageKey : null
        }
      />
    </>
  )
}

function NewRoomModal({
  open,
  busy,
  personas,
  onClose,
  onSubmit,
  errorKey,
}: {
  open: boolean
  busy: boolean
  personas: Awaited<ReturnType<typeof api.listPersonas>>
  onClose: () => void
  onSubmit: (title: string, personaIds: string[]) => void
  errorKey: string | null
}) {
  const { t } = useTranslation()
  const [title, setTitle] = useState('')
  const [selected, setSelected] = useState<string[]>([])

  const valid = title.trim().length > 0

  return (
    <Modal
      open={open}
      title={t('rooms.newTitle')}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!valid || busy} onClick={() => onSubmit(title.trim(), selected)}>
            {busy ? t('common.saving') : t('rooms.create')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label={t('rooms.titleField')} required>
          <Input
            value={title}
            maxLength={80}
            autoFocus
            placeholder={t('rooms.titlePlaceholder')}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && valid && !busy) onSubmit(title.trim(), selected)
            }}
          />
        </Field>
        <Field label={t('rooms.selectPersonas')} hint={t('rooms.selectHint')}>
          {personas.length === 0 ? (
            <p className="text-xs text-tertiary">{t('rooms.noPersona')}</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {personas.map((p) => {
                const active = selected.includes(p.id)
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setSelected((prev) =>
                        active ? prev.filter((id) => id !== p.id) : [...prev, p.id],
                      )
                    }
                    className={cn(
                      'rounded-pill border px-3 py-1.5 text-[13px] transition-colors duration-[180ms]',
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-line text-secondary hover:bg-muted',
                    )}
                  >
                    {p.name}
                  </button>
                )
              })}
            </div>
          )}
        </Field>
        {errorKey ? <p className="text-xs text-danger">{t(errorKey)}</p> : null}
      </div>
    </Modal>
  )
}
