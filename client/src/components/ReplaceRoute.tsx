import { useEffect } from 'react'
import { useNavigate, type To } from 'react-router-dom'
import { replaceRoute } from '../utils/historyEntry'

// <Navigate replace>, through replaceRoute: a browser that refuses the write gets the address by a
// load, where the router's own throw took the page to its error screen.
export default function ReplaceRoute({ to, state }: { to: To; state?: unknown }) {
  const navigate = useNavigate()
  const path = JSON.stringify(to)
  useEffect(() => {
    replaceRoute(navigate, JSON.parse(path) as To, { state })
  }, [navigate, path, state])
  return null
}
