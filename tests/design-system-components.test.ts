import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const source = (path: string) =>
  readFileSync(join(process.cwd(), path), 'utf8');

describe('ZIP design-system component adoption', () => {
  it('shop app on phones uses the bottom bar (More) instead of a menu drawer; the admin console keeps its drawer', () => {
    const merchantLayout = source('src/components/AppLayout.tsx');
    const platformLayout = source('src/pages/admin/AdminLayout.tsx');

    expect(merchantLayout).not.toContain('<Drawer');
    expect(merchantLayout).toContain('className="hidden lg:flex"');
    expect(platformLayout).toContain("import { Drawer } from '../../components/ui/Drawer'");
    expect(platformLayout).toContain('<Drawer');
    expect(merchantLayout).not.toContain('mobile-nav-dialog');
    expect(platformLayout).not.toContain('mobile-nav-dialog');
  });

  it('keeps drawer behavior accessible and modal', () => {
    const drawer = source('src/components/ui/Drawer.tsx');

    expect(drawer).toContain('<dialog');
    expect(drawer).toContain('showModal()');
    expect(drawer).toContain('containDialogFocus');
    expect(drawer).toContain('onCancel=');
    expect(drawer).toContain('event.target === event.currentTarget');
    expect(drawer).toContain("document.body.style.overflow = 'hidden'");
  });

  it('uses the shared metric component on merchant summary screens', () => {
    // Rebuilt screens use the Usetally kit's <Stat>; the rest still use KpiCard.
    expect(source('src/pages/DashboardPage.tsx')).toMatch(/<Stat[\s>]/);
    expect(source('src/pages/reports/ReportsPage.tsx')).toMatch(/<Stat[\s>]/);
    const jobs = source('src/pages/jobs/JobsPage.tsx');
    expect(jobs).toMatch(/<Stat[\s>]/);
    expect(jobs).not.toContain('className="stat-card"');
  });

  it('uses the extracted typography and semantic tokens for metrics and drawers', () => {
    const components = source('src/styles/waya-components.css');
    const surfaces = source('src/styles/waya.css');

    expect(components).toContain('font-family: var(--font-display)');
    expect(components).toContain('background: var(--color-panel)');
    expect(surfaces).toContain('.drawer::backdrop');
    expect(surfaces).toContain('@media (prefers-reduced-motion: reduce)');
  });
});
