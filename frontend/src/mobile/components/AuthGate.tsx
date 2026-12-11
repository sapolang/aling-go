import { authenticate } from '../api'
import { errorMessage } from '../helpers'
import { useState } from 'react'

export function AuthGate({ onSuccess }: { onSuccess: () => void }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    if (!code.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await authenticate(code.trim())
      onSuccess()
    } catch (err) {
      setError(errorMessage(err, '验证失败'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="m-center">
      <div style={{ width: '100%', maxWidth: 360 }}>
        <h1 className="m-title">语练 · 手机</h1>
        <p className="m-subtitle" style={{ marginBottom: 24 }}>
          请输入桌面端「设置 → 手机访问」里显示的访问码
        </p>
        <input
          className="m-input"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="访问码"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit()
          }}
        />
        {error && <p className="m-error">{error}</p>}
        <button
          className="m-button m-button-primary"
          style={{ width: '100%', marginTop: 12 }}
          disabled={busy || !code.trim()}
          onClick={() => void submit()}
        >
          {busy ? '验证中…' : '进入'}
        </button>
        <p className="m-hint">需先在桌面应用「设置 → 手机访问」里开启服务。</p>
      </div>
    </div>
  )
}
