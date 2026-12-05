// Read out to screen readers when a link or search result shows what the view hid: the filter
// hiding it goes back to All, A-Z goes off (it shows no level or section), or both. Only one
// filter is ever set. Import-free: e2e specs load it.
const sentence = (text: string) => `${text}${/[.!?]$/.test(text) ? '' : '.'}`

export const REVEAL_COPY = {
  shown: (name: string) => sentence(`Filter set to All to show ${name}`),
  azOff: (name: string) => sentence(`A\u2013Z turned off to show ${name}`),
  azOffAndShown: (name: string) => sentence(`A\u2013Z turned off and filter set to All to show ${name}`),
} as const
