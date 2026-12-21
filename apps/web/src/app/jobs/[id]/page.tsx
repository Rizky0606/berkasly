import AppShell from '../../../components/layout/AppShell';
import JobWorkspace from '../../../components/job/JobWorkspace';

export default async function JobRoute({ params }: Readonly<{ params: Promise<{ id: string }> }>) {
  const { id } = await params;
  return <AppShell><JobWorkspace jobId={id} /></AppShell>;
}
