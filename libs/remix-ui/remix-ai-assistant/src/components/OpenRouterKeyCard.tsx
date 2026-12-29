import React, { useState } from 'react'

interface OpenRouterKeyCardProps {
  /** Resolves to an error message, or null once the key is stored. */
  onSave: (key: string) => Promise<string | null>
  onSkip: () => void
}

/**
 * Shown on the first message when no OpenRouter key is stored: Remix no longer
 * pays for AI requests, so the user brings their own.
 */
export const OpenRouterKeyCard: React.FC<OpenRouterKeyCardProps> = ({ onSave, onSkip }) => {
  const [key, setKey] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    setBusy(true)
    try {
      setError(await onSave(key))
    } catch (e: any) {
      setError(e?.message || 'Could not save the key')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="alert alert-info mx-2 mb-1 py-2 px-3" role="alert" data-id="ai-openrouter-key-card" style={{ borderRadius: 8, fontSize: '0.85rem' }}>
      <div className="fw-bold">Add your OpenRouter API key to use Remix AI</div>
      <div className="small mt-1">
        Remix AI runs on your own OpenRouter account.{' '}
        <a href="https://openrouter.ai/keys" target="_blank" rel="noopener noreferrer" data-id="ai-openrouter-key-link">Create a key</a>
        {' '}in a minute. OpenRouter also offers free models, so you don&apos;t have to pay anything: look for the <span className="badge bg-success">Free</span> badge in the model picker (free models allow about 50 requests a day until you buy 10 credits). Your key stays in this browser, so set a spend limit on it at OpenRouter. Inline code completion works with a local Ollama model only.
      </div>
      <form className="d-flex gap-2 mt-2" onSubmit={(e) => { e.preventDefault(); void save() }}>
        <input
          type="password"
          className="form-control form-control-sm"
          placeholder="sk-or-..."
          autoComplete="off"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          data-id="ai-openrouter-key-input"
        />
        <button type="submit" className="btn btn-sm btn-primary" disabled={busy || !key.trim()} data-id="ai-openrouter-key-save">
          {busy ? 'Checking…' : 'Save'}
        </button>
      </form>
      {error && <div className="text-danger small mt-1" data-id="ai-openrouter-key-error">{error}</div>}
      <div className="mt-2">
        <button type="button" className="btn btn-sm btn-outline-secondary" onClick={onSkip} data-id="ai-openrouter-key-skip">Skip</button>
      </div>
    </div>
  )
}
