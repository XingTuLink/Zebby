import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Profile } from '@zebby/shared'
import { api, ApiError } from '../lib/api.js'
import { AUTH_QUERY_KEY } from '../lib/auth.js'
import { Avatar, AvatarPicker } from '../components/Avatar.js'
import {
  Button,
  Card,
  Field,
  Input,
  Select,
  Spinner,
  TextArea,
} from '../components/ui.js'
import { PageHeader } from '../App.js'

export function ProfilePage() {
  const { t } = useTranslation()
  // 后端错误 key 是动态字符串，按 key 直接查文案
  const tt = t as (key: string) => string
  const queryClient = useQueryClient()
  const profileQuery = useQuery({ queryKey: ['profile'], queryFn: api.getProfile })

  const [displayName, setDisplayName] = useState('')
  const [bio, setBio] = useState('')
  const [contact, setContact] = useState('')
  const [visibility, setVisibility] =
    useState<Profile['contactVisibility']>('workspace')
  const [avatarKind, setAvatarKind] = useState<Profile['avatarKind']>('default')
  const [avatarRef, setAvatarRef] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [errorKey, setErrorKey] = useState<string | null>(null)

  useEffect(() => {
    const p = profileQuery.data
    if (!p) return
    setDisplayName(p.displayName)
    setBio(p.bio)
    setContact(p.contact)
    setVisibility(p.contactVisibility)
    setAvatarKind(p.avatarKind)
    setAvatarRef(p.avatarRef)
  }, [profileQuery.data])

  const save = useMutation({
    mutationFn: () =>
      api.updateProfile({
        displayName,
        bio,
        contact,
        contactVisibility: visibility,
        avatarKind,
        avatarRef,
      }),
    onSuccess: (profile) => {
      queryClient.setQueryData(['profile'], profile)
      // 头像/展示名同步到侧边栏的会话投影
      void queryClient.invalidateQueries({ queryKey: AUTH_QUERY_KEY })
      setSaved(true)
      setErrorKey(null)
      window.setTimeout(() => setSaved(false), 2000)
    },
    onError: (err) => setErrorKey(err instanceof ApiError ? err.messageKey : 'error.generic'),
  })

  if (profileQuery.isLoading) {
    return (
      <div className="flex justify-center py-24 text-secondary">
        <Spinner />
      </div>
    )
  }

  return (
    <>
      <PageHeader title={t('profile.title')} subtitle={t('profile.subtitle')} />

      <div className="flex max-w-2xl flex-col gap-5">
        <Card>
          <div className="flex items-start gap-6">
            <Avatar avatarRef={avatarRef} size={72} />
            <div className="min-w-0 flex-1">
              <h2 className="mb-3 text-[15px] font-medium">
                {t('profile.avatar')}
              </h2>
              <AvatarPicker
                value={avatarRef}
                onChange={({ kind, ref }) => {
                  setAvatarKind(kind)
                  setAvatarRef(ref)
                }}
                onError={setErrorKey}
              />
            </div>
          </div>
        </Card>

        <Card className="flex flex-col gap-4">
          <Field label={t('profile.displayName')} htmlFor="displayName">
            <Input
              id="displayName"
              value={displayName}
              maxLength={40}
              placeholder={t('profile.displayNamePlaceholder')}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </Field>

          <Field label={t('profile.bio')} htmlFor="bio">
            <TextArea
              id="bio"
              rows={3}
              maxLength={500}
              value={bio}
              placeholder={t('profile.bioPlaceholder')}
              onChange={(e) => setBio(e.target.value)}
            />
          </Field>

          <Field label={t('profile.contact')} htmlFor="contact">
            <Input
              id="contact"
              value={contact}
              maxLength={200}
              placeholder={t('profile.contactPlaceholder')}
              onChange={(e) => setContact(e.target.value)}
            />
          </Field>

          <Field
            label={t('profile.contactVisibility')}
            htmlFor="visibility"
          >
            <Select
              id="visibility"
              value={visibility}
              onChange={(e) =>
                setVisibility(e.target.value as Profile['contactVisibility'])
              }
            >
              <option value="workspace">{t('profile.visWorkspace')}</option>
              <option value="private">{t('profile.visPrivate')}</option>
            </Select>
          </Field>
        </Card>

        <div className="flex items-center gap-3">
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            {save.isPending ? <Spinner /> : null}
            {t('common.save')}
          </Button>
          {saved ? (
            <span className="inline-flex items-center gap-1 text-[13px] text-success">
              <CheckCircle2 size={15} strokeWidth={1.5} />
              {t('common.saved')}
            </span>
          ) : null}
          {errorKey ? (
            <span className="text-[13px] text-danger">{tt(errorKey)}</span>
          ) : null}
        </div>

        <p className="flex items-center gap-1.5 text-xs text-tertiary">
          <ShieldCheck size={13} strokeWidth={1.5} />
          {t('profile.keyLocalNote')}
        </p>
      </div>
    </>
  )
}
