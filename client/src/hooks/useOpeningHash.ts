import { useState } from 'react'
import { useLocation } from 'react-router-dom'

/**
 * The hash `page` opened with: kept through links within the page, taken afresh when the route
 * shows another page. In state, set in render, so the page's first commit has it and a render
 * React sets aside can't keep a stale one.
 */
export function useOpeningHash(page: string | undefined): string {
  const { hash } = useLocation()
  const [opened, setOpened] = useState({ page, hash })
  if (opened.page !== page) setOpened({ page, hash })
  return opened.hash
}
