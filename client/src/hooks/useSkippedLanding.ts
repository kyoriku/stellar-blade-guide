import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { replaceRoute, skippedLanding } from '../utils/historyEntry'

// A page whose landing was skipped while the reader was elsewhere (landFrom): back on its entry,
// once `when` holds, it goes on to that landing. Says whether it will.
export function useSkippedLanding(when: boolean): boolean {
  const navigate = useNavigate()
  const location = useLocation()
  const landing = when ? skippedLanding({ key: location.key, path: location.pathname }) : undefined
  useEffect(() => {
    if (landing) replaceRoute(navigate, landing.to, { state: landing.state })
  }, [landing, navigate])
  return landing !== undefined
}
