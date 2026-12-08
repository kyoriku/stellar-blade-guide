import type { Page } from '@playwright/test';

// Chrome's own accessibility tree, through the DevTools protocol: the names and roles a screen
// reader gets, which Playwright's own name computation only approximates.

// Chrome's name for each element a selector finds, in document order.
export async function chromeNames(page: Page, selector: string): Promise<string[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector });
    const names: string[] = [];
    for (const nodeId of nodeIds) {
      const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
      names.push(String(nodes[0]?.name?.value ?? ''));
    }
    return names;
  } finally {
    await cdp.detach();
  }
}

export type AXNode = { role: string; name: string; path: string[] };

// Every node Chrome exposes, in tree order, each with the roles of the exposed nodes above it.
export async function chromeTree(page: Page): Promise<AXNode[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const out: AXNode[] = [];
    const walk = (id: string, path: string[]) => {
      const n = byId.get(id);
      if (!n) return;
      const role = String(n.role?.value ?? '');
      if (!n.ignored) out.push({ role, name: String(n.name?.value ?? ''), path });
      const below = n.ignored ? path : [...path, role];
      for (const child of n.childIds ?? []) walk(child, below);
    };
    const root = nodes.find((n) => !n.parentId);
    if (root) walk(root.nodeId, []);
    return out;
  } finally {
    await cdp.detach();
  }
}
