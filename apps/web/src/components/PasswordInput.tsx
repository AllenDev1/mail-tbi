import { useState, type InputHTMLAttributes } from 'react'
import { Icon } from './Icons'

// A password input with a button that shows or hides what was typed.
export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [shown, setShown] = useState(false)
  return (
    <span className="password-field">
      <input {...props} type={shown ? 'text' : 'password'} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      <button type="button" className="icon-btn" onClick={() => setShown(!shown)}
        aria-label={shown ? 'Hide password' : 'Show password'} title={shown ? 'Hide password' : 'Show password'}>
        <Icon name={shown ? 'eyeOff' : 'eye'} />
      </button>
    </span>
  )
}
