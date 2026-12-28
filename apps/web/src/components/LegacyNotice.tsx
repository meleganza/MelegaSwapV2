import { useEffect, useState } from 'react'

const LEGACY_HOST = 'legacy.melega.finance'

/** Shown only on legacy.melega.finance: the classic DEX now serves withdrawals only. */
export function LegacyNotice() {
  const [show, setShow] = useState(false)
  useEffect(() => {
    setShow(window.location.hostname === LEGACY_HOST)
  }, [])
  if (!show) return null
  return (
    <div
      role="status"
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 1000,
        padding: '10px 16px',
        background: '#F2C94C',
        color: '#1b1a17',
        fontSize: 14,
        lineHeight: 1.4,
        textAlign: 'center',
        fontWeight: 600,
      }}
    >
      Classic MelegaDEX is open only to withdraw from old farms, pools and liquidity.{' '}
      Trade, Earn and Tools are on{' '}
      <a href="https://www.melega.finance" style={{ color: '#1b1a17', textDecoration: 'underline' }}>
        www.melega.finance
      </a>
      .
    </div>
  )
}
