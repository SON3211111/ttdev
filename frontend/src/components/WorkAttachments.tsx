import { askConfirm } from './ask-confirm'
import { useEffect, useState } from 'react'
import { Download, FileText, Image as ImageIcon, Paperclip, Trash2, UploadCloud } from 'lucide-react'
import { teamGet, teamWrite, withTeam } from '../api/team'

type FileItem = { id: number; filename: string; size: number }

const size = (bytes: number) => bytes < 1024 * 1024 ? Math.max(1, Math.ceil(bytes / 1024)) + 'KB' : (bytes / 1024 / 1024).toFixed(1) + 'MB'

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : '첨부 파일을 처리하지 못했습니다.'
}

export default function WorkAttachments({ path, teamId, canEdit, onCount }: { path: string; teamId?: number; canEdit: boolean; onCount?: (count: number) => void }) {
  const [files, setFiles] = useState<FileItem[]>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [uploading, setUploading] = useState('')
  const [dragging, setDragging] = useState(false)
  const base = withTeam(path, teamId)
  useEffect(() => { if (files) onCount?.(files.length) }, [files, onCount])

  useEffect(() => {
    const controller = new AbortController()
    teamGet<FileItem[]>(base, controller.signal).then(setFiles).catch(error => {
      if (!controller.signal.aborted) setError(errorMessage(error))
    })
    return () => controller.abort()
  }, [base])

  // 첨부(2026-12-17): 파일을 고르거나 상자에 끌어다 놓으면 바로 올린다(따로 '첨부' 버튼 없음).
  async function upload(file: File | null | undefined, input?: HTMLInputElement) {
    if (!file || !file.size) return
    setError('')
    if (!/^(application\/pdf|image\/png|image\/jpeg)$/.test(file.type)) {
      setError('PDF, PNG, JPEG 파일만 올릴 수 있습니다.')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('첨부 파일은 5MB까지 올릴 수 있습니다.')
      return
    }
    setPending(true)
    setUploading(file.name)
    try {
      const url = new URL('/api/team/' + base, location.origin)
      url.searchParams.set('name', file.name)
      const response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': file.type },
        body: file, signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok) {
        const payload = await response.json().catch(() => null)
        throw new Error(payload?.fieldErrors?.[0]?.message || payload?.message || '첨부 파일을 저장하지 못했습니다.')
      }
      const item: FileItem = await response.json()
      setFiles(previous => [item, ...(previous ?? [])])
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      if (input) input.value = ''
      setPending(false)
      setUploading('')
    }
  }

  async function remove(file: FileItem) {
    setError('')
    setPending(true)
    try {
      await teamWrite(withTeam(path + '/' + file.id, teamId), 'DELETE')
      setFiles(previous => previous?.filter(item => item.id !== file.id))
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setPending(false)
    }
  }

  const href = (file: FileItem) => '/api/team/' + withTeam(path + '/' + file.id, teamId)
  return <section className="sw-work-files sw-files" aria-labelledby="sw-files-title">
    <h3 id="sw-files-title"><Paperclip size={16} aria-hidden="true" />첨부 파일{!!files?.length && <span className="sw-files-count">{files.length}</span>}</h3>
    {error && <p role="alert" className="sw-error">{error}</p>}
    {!!files?.length && <ul className="sw-files-list">{files.map(file => {
      const image = /\.(png|jpe?g)$/i.test(file.filename)
      return <li key={file.id}>
        <span className={'sw-files-icon' + (image ? ' is-image' : '')} aria-hidden="true">{image ? <ImageIcon size={17} /> : <FileText size={17} />}</span>
        <span className="sw-files-meta"><a href={href(file)} download title={file.filename}>{file.filename}</a><small>{size(file.size)}</small></span>
        <a className="sw-files-action" href={href(file)} download aria-label={file.filename + ' 내려받기'} title="내려받기"><Download size={16} aria-hidden="true" /></a>
        {canEdit && <button className="sw-files-action is-danger" type="button" disabled={pending} title="삭제"
          aria-label={file.filename + ' 삭제'} onClick={() => { void askConfirm({ title: '첨부 파일을 삭제할까요?', name: file.filename, text: '삭제하면 되살릴 수 없어요.', action: '삭제', tone: 'danger' }).then(yes => { if (yes) void remove(file) }) }}><Trash2 size={16} aria-hidden="true" /></button>}
      </li>
    })}</ul>}
    {files?.length === 0 && !canEdit && <p className="sw-files-empty">첨부된 파일이 없습니다.</p>}
    {canEdit && files && <label className={'sw-files-drop' + (dragging ? ' is-over' : '') + (pending ? ' is-busy' : '')}
      onDragOver={event => { event.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)}
      onDrop={event => { event.preventDefault(); setDragging(false); if (!pending) void upload(event.dataTransfer.files[0]) }}>
      <UploadCloud size={22} aria-hidden="true" />
      <span><b>{uploading ? uploading + ' 올리는 중…' : '파일 선택'}</b>{!uploading && <> 또는 여기로 끌어다 놓기</>}</span>
      <small>PDF·PNG·JPEG, 파일당 최대 5MB</small>
      <input className="sr-only" type="file" name="attachment" accept="application/pdf,image/png,image/jpeg" disabled={pending}
        onChange={event => void upload(event.target.files?.[0], event.target)} />
    </label>}
  </section>
}
