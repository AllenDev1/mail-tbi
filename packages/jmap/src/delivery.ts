// Why a recipient's mail server refused a message, in words the sender can act on.
// The server's own reply is written for mail administrators (status codes, SPF/DKIM
// results, IP addresses, tracking ids), so it is kept only as `detail`.

export type DeliveryProblem =
  | 'no-such-address' // the address does not exist
  | 'sender-not-trusted' // their server could not confirm the mail came from us (SPF/DKIM/DMARC): ours to fix
  | 'mailbox-full'
  | 'too-large'
  | 'refused' // policy or spam filter
  | 'try-later' // a temporary failure
  | 'other'

export interface DeliveryFailure {
  email: string
  problem: DeliveryProblem
  /** One sentence: what happened. */
  reason: string
  /** One sentence: what the sender can do about it. */
  advice: string
  /** The server's reply as it came, for an administrator. */
  detail: string
}

const AUTH = /\b(spf|dkim|dmarc|unauthenticated|not authenticated|authentication (results|required|failed))\b/i
const NO_SUCH = /does ?n[o']t exist|no such (user|mailbox|recipient)|user unknown|unknown user|recipient (not found|unknown|rejected)|address rejected|invalid recipient|mailbox (unavailable|not found)/i
const FULL = /mailbox (is )?full|over ?quota|quota exceeded|insufficient storage/i
const LARGE = /too (large|big)|size limit|message size|exceeds .*size/i

/** Turns a recipient's SMTP reply into a DeliveryFailure. */
export function explainDelivery(email: string, reply: string): DeliveryFailure {
  const detail = reply.trim()
  const enhanced = detail.match(/\b([245])\.(\d{1,3})\.(\d{1,3})\b/)
  const code = enhanced ? `${enhanced[1]}.${enhanced[2]}.${enhanced[3]}` : ''
  const basic = Number(detail.match(/^\s*(?:Code:\s*)?(\d{3})\b/)?.[1] ?? 0)
  const temporary = code.startsWith('4') || (basic >= 400 && basic < 500)
  const domain = email.split('@')[1] || 'Their mail server'

  const problem: DeliveryProblem =
    AUTH.test(detail) && (code.startsWith('5.7') || !code) ? 'sender-not-trusted'
      : code === '5.1.1' || code === '5.1.10' || NO_SUCH.test(detail) ? 'no-such-address'
        : code === '5.2.2' || code === '4.2.2' || FULL.test(detail) ? 'mailbox-full'
          : code === '5.3.4' || code === '5.2.3' || LARGE.test(detail) ? 'too-large'
            : temporary ? 'try-later'
              : code.startsWith('5.7') ? 'refused'
                : 'other'

  const words: Record<DeliveryProblem, [string, string]> = {
    'no-such-address': ["This address doesn't exist.", 'Check it for typos, then send the message again.'],
    'sender-not-trusted': [
      `${domain} didn't accept mail from our server: it couldn't confirm the mail really came from us.`,
      "You can't fix this yourself, and sending again won't help yet. Tell your administrator.",
    ],
    'mailbox-full': ['Their mailbox is full.', 'Try again later, or reach them another way.'],
    'too-large': ['The message is too large for their mail server.', 'Remove some attachments or share a link instead, then send it again.'],
    refused: [`${domain} refused the message.`, 'Their spam filter may have stopped it. Ask them to check, or tell your administrator if it keeps happening.'],
    'try-later': ["Their mail server couldn't take the message right now.", 'Try sending it again in a little while.'],
    other: [`${domain} refused the message.`, 'Try again later. If it keeps happening, tell your administrator and give them the technical details.'],
  }
  const [reason, advice] = words[problem]
  return { email, problem, reason, advice, detail }
}
