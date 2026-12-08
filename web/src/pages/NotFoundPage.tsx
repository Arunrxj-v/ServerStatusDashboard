import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Button, Card, PageHeader } from '../components/ui';

export function NotFoundPage(): React.JSX.Element {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader title="Page not found" subtitle="This dashboard route does not exist." />
      <Card className="p-6">
        <p className="text-sm text-ink-secondary">
          The requested URL is not part of the Homelab Monitor dashboard.
        </p>
        <Button variant="primary" className="mt-4" onClick={() => navigate('/')}>
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to overview
        </Button>
      </Card>
    </div>
  );
}
