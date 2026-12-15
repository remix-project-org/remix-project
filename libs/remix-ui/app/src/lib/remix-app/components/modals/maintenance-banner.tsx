import React, { useContext, useEffect, useState } from 'react'
import { FormattedMessage } from 'react-intl'
import { AppContext } from '../../context/context'

export const MaintenanceBanner = () => {
  const { appConfig } = useContext(AppContext) || ({} as any)
  const isMaintenanceMode = appConfig?.['system.maintenance_mode'] === true
  const [dismissed, setDismissed] = useState(false)

  // Dismissal only lasts for the current maintenance window
  useEffect(() => {
    if (!isMaintenanceMode) setDismissed(false)
  }, [isMaintenanceMode])

  if (!isMaintenanceMode || dismissed) return null

  return (
    <div
      className="d-flex align-items-center justify-content-center px-3 py-1"
      style={{ backgroundColor: '#c9a000', color: '#000', fontSize: '0.85rem', flexShrink: 0 }}
      data-id="maintenanceBanner"
      role="status"
    >
      <i className="fas fa-tools me-2"></i>
      <span>
        <FormattedMessage id="remixApp.maintenanceBanner" />
      </span>
      <button
        className="btn btn-sm p-0 ms-3 border-0"
        style={{ color: 'inherit', lineHeight: 1 }}
        onClick={() => setDismissed(true)}
        aria-label="Dismiss"
        data-id="maintenanceBannerDismiss"
      >
        <i className="fas fa-times"></i>
      </button>
    </div>
  )
}

export default MaintenanceBanner
