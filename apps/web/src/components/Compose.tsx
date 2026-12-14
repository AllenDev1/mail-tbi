import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { parseAddressList, type Identity, type Me, type SendResult } from '@tbi/jmap'
import { errorText, mail } from '../lib'
import { Icon } from './Icons'
import { Notice } from './Notice'
import { FormatBar } from './FormatBar'
import { useConfirm } from '../useConfirm'
import { editLink, htmlForSending, htmlToText, pasteClean, sanitizeHtml, textToHtml } from '../richtext'

export interface ComposeInit {
  to?: string
  cc?: string
  subject?: string
  text?: string
  from?: string
  inReplyTo?: string[] | null
  references?: string[] | null
  attachments?: { blobId: string; type: string; name: string; size: number }[]
}

const MAX_ATTACHMENTS_MB = 25

// Address fields: the browser's own autofill paints a highlight over the dark theme and offers
// unrelated saved addresses, so it is off here.
const ADDRESS_INPUT = { autoComplete: 'off', spellCheck: false, autoCapitalize: 'off' } as const

export function Compose({ init, me, onClose, onSent }: { init: ComposeInit; me: Me; onClose: () => void; onSent: (r: SendResult) => void }) {
  const [identities, setIdentities] = useState<Identity[]>([])
  const [from, setFrom] = useState(init.from ?? me.login)
  const [to, setTo] = useState(init.to ?? '')
  const [cc, setCc] = useState(init.cc ?? '')
  const [bcc, setBcc] = useState('')
  const [showCc, setShowCc] = useState(!!init.cc)
  const [showBcc, setShowBcc] = useState(false)
  const [subject, setSubject] = useState(init.subject ?? '')
  const [showFormat, setShowFormat] = useState(() => localStorage.getItem('compose.formatBar') !== 'off')
  const [attachments, setAttachments] = useState(init.attachments ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirm, confirmDialog] = useConfirm()
  const [minimized, setMinimized] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const isExpanded = expanded && !minimized
  const fileRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const morphFrom = useRef<{ rect: DOMRect; radius: string } | null>(null)

  // Remember where the window is before a size change, then (below) animate it from
  // there to wherever the new layout puts it, so it grows out of / back into its spot.
  function morph(update: () => void) {
    const el = boxRef.current
    if (el) morphFrom.current = { rect: el.getBoundingClientRect(), radius: getComputedStyle(el).borderRadius }
    update()
  }

  useLayoutEffect(() => {
    const el = boxRef.current, from = morphFrom.current
    morphFrom.current = null
    if (!el || !from || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const to = el.getBoundingClientRect(), radius = getComputedStyle(el).borderRadius
    const frame = (r: DOMRect, borderRadius: string) => ({
      top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px`, height: `${r.height}px`,
      right: 'auto', bottom: 'auto', margin: '0', borderRadius,
    })
    el.animate([frame(from.rect, from.radius), frame(to, radius)], { duration: 320, easing: 'cubic-bezier(.2, .8, .2, 1)' })
  }, [isExpanded, minimized])

  // Every address I own can send: identities from the server plus aliases on other
  // company domains (an identity is created for an alias on first use).
  const fromOptions = [...new Set([...identities.map((i) => i.email.toLowerCase()), ...me.addresses])]

  // The editor is uncontrolled (React re-rendering a contentEditable loses the caret):
  // fill it once, then read it back when sending.
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) return
    body.innerHTML = textToHtml(init.text ?? '')
    if (init.to) {
      body.focus()
      document.getSelection()?.collapse(body, 0)
    }
  }, [init.text, init.to])

  useEffect(() => {
    let live = true
    mail.identities().then((ids) => {
      if (!live) return
      setIdentities(ids)
      const body = bodyRef.current
      const sig = ids[0]?.htmlSignature ? sanitizeHtml(ids[0].htmlSignature) : textToHtml(ids[0]?.textSignature ?? '')
      if (body && !init.text && (ids[0]?.htmlSignature || ids[0]?.textSignature)) {
        body.insertAdjacentHTML('beforeend', `${textToHtml('\n\n-- ')}<div>${sig}</div>`)
      }
    }).catch(() => {})
    return () => { live = false }
  }, [init.text])

  function toggleFormat() {
    localStorage.setItem('compose.formatBar', showFormat ? 'off' : 'on')
    setShowFormat(!showFormat)
  }

  async function addFiles(files: FileList | null) {
    if (!files) return
    setError('')
    const total = attachments.reduce((n, a) => n + a.size, 0) + Array.from(files).reduce((n, f) => n + f.size, 0)
    if (total > MAX_ATTACHMENTS_MB * 1024 * 1024) {
      setError(`Attachments are limited to ${MAX_ATTACHMENTS_MB} MB per message.`)
      return
    }
    for (const f of Array.from(files)) {
      try {
        const r = await mail.upload(f, f.type)
        setAttachments((a) => [...a, { blobId: r.blobId, type: f.type || 'application/octet-stream', name: f.name, size: f.size }])
      } catch (e) {
        setError(`Could not attach ${f.name}: ${errorText(e)}`)
      }
    }
  }

  async function send() {
    const t = parseAddressList(to), c = parseAddressList(cc), b = parseAddressList(bcc)
    const invalid = [...t.invalid, ...c.invalid, ...b.invalid]
    if (invalid.length) return setError(`Check these addresses: ${invalid.join(', ')}`)
    if (!t.valid.length && !c.valid.length && !b.valid.length) return setError('Add at least one recipient.')
    if (!subject.trim() && !(await confirm({
      title: 'Send without a subject?', icon: 'send', confirmLabel: 'Send anyway',
      body: <p>Messages with a subject are easier for the recipient to find later.</p>,
    }))) return
    setBusy(true)
    setError('')
    try {
      const identity = identities.find((i) => i.email.toLowerCase() === from.toLowerCase())
      const body = bodyRef.current!
      const result = await mail.send({
        from: { name: identity?.name || me.displayName || null, email: from },
        to: t.valid, cc: c.valid, bcc: b.valid, subject, text: htmlToText(body), html: htmlForSending(body),
        inReplyTo: init.inReplyTo, references: init.references, attachments,
      })
      onSent(result)
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <>
    {confirmDialog}
    <div className={`compose-backdrop ${isExpanded ? 'show' : ''}`} onClick={() => morph(() => setExpanded(false))} />
    <div ref={boxRef} className={`compose ${minimized ? 'min' : ''} ${isExpanded ? 'expanded' : ''}`} role="dialog" aria-label="New message"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send() }
        else if (e.key === 'Escape' && isExpanded) { e.stopPropagation(); morph(() => setExpanded(false)) }
      }}>
      <header onClick={() => morph(() => setMinimized(!minimized))}>
        <b>{subject || 'New message'}</b>
        <span className="compose-actions">
          <button className="icon-btn light" title={isExpanded ? 'Exit full screen' : 'Full screen'}
            onClick={(e) => { e.stopPropagation(); morph(() => { setMinimized(false); setExpanded(!isExpanded) }) }}>
            <Icon name={isExpanded ? 'collapse' : 'expand'} size={16} />
          </button>
          <button className="icon-btn light" title="Close" onClick={(e) => { e.stopPropagation(); onClose() }}><Icon name="close" /></button>
        </span>
      </header>
      {/* Hidden rather than unmounted when minimised: the editor holds the message. */}
      <div className="compose-body" hidden={minimized}>
          <div className="fields">
            {fromOptions.length > 1 && (
              <label><span className="field-name">From</span>
                <select value={from} onChange={(e) => setFrom(e.target.value)}>
                  {fromOptions.map((a) => <option key={a} value={a}>{a}</option>)}
                </select>
              </label>
            )}
            <label><span className="field-name">To</span>
              <input value={to} onChange={(e) => setTo(e.target.value)} autoFocus={!init.to} {...ADDRESS_INPUT} />
              {!showCc && <button type="button" className="field-toggle" title="Add Cc recipients" onClick={() => setShowCc(true)}>Cc</button>}
              {!showBcc && <button type="button" className="field-toggle" title="Add Bcc recipients" onClick={() => setShowBcc(true)}>Bcc</button>}
            </label>
            {showCc && (
              <label><span className="field-name">Cc</span><input value={cc} onChange={(e) => setCc(e.target.value)} autoFocus={!init.cc} {...ADDRESS_INPUT} />
                <button type="button" className="icon-btn remove-field" title="Remove Cc"
                  onClick={(e) => { e.preventDefault(); setCc(''); setShowCc(false) }}><Icon name="close" size={15} /></button>
              </label>
            )}
            {showBcc && (
              <label><span className="field-name">Bcc</span><input value={bcc} onChange={(e) => setBcc(e.target.value)} autoFocus {...ADDRESS_INPUT} />
                <button type="button" className="icon-btn remove-field" title="Remove Bcc"
                  onClick={(e) => { e.preventDefault(); setBcc(''); setShowBcc(false) }}><Icon name="close" size={15} /></button>
              </label>
            )}
            <label><input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" aria-label="Subject" /></label>
          </div>
          <div ref={bodyRef} className="editor" contentEditable suppressContentEditableWarning role="textbox"
            aria-multiline="true" aria-label="Message" onPaste={pasteClean}
            onKeyDown={(e) => {
              if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); editLink(e.currentTarget) }
            }} />
          {attachments.length > 0 && (
            <ul className="attachments">
              {attachments.map((a) => (
                <li key={a.blobId}>
                  <Icon name="clip" size={15} /> {a.name}
                  <button className="icon-btn" title="Remove" onClick={() => setAttachments(attachments.filter((x) => x !== a))}><Icon name="close" size={14} /></button>
                </li>
              ))}
            </ul>
          )}
          {error && <div className="compose-error"><Notice kind="error" onDismiss={() => setError('')}>{error}</Notice></div>}
          {showFormat && <FormatBar editorRef={bodyRef} />}
          <footer>
            <button className="btn primary" disabled={busy} onClick={send} title="Send (Ctrl+Enter)">{busy ? 'Sending…' : 'Send'}</button>
            <button className={`icon-btn ${showFormat ? 'on' : ''}`} title={showFormat ? 'Hide formatting options' : 'Formatting options'}
              aria-pressed={showFormat} onClick={toggleFormat}><Icon name="format" /></button>
            <button className="icon-btn" title="Attach files" onClick={() => fileRef.current?.click()}><Icon name="clip" /></button>
            <input ref={fileRef} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
            <span className="spacer" />
          </footer>
      </div>
    </div>
    </>
  )
}
