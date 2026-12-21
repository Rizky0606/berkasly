import { getToolBySlug } from '@berkasly/core';

import ToolPage from '../../../components/tool/ToolPage';
import { getServerRuntime } from '../../../lib/server.js';
import AppShell from '../../../components/layout/AppShell';
import { messages } from '../../../messages/id';

export default async function ToolRoute({ params }: Readonly<{ params: Promise<{ slug: string }> }>) {
  const { slug } = await params;
  const tool = getToolBySlug(slug, { heifEnabled: getServerRuntime().config.HEIF_ENABLED });

  if (tool === undefined) {
    return (
      <AppShell>
        <section className="catalog-state" role="alert" aria-labelledby="tool-not-found-title">
          <span className="state-icon" aria-hidden="true">!</span>
          <h1 id="tool-not-found-title">{messages.tool.notFoundTitle}</h1>
          <p>{messages.tool.notFoundDescription}</p>
          <a className="button-secondary" href="/">{messages.tool.backHome}</a>
        </section>
      </AppShell>
    );
  }

  return <AppShell><ToolPage tool={tool} /></AppShell>;
}
