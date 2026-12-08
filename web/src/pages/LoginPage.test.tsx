import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as ApiClientModule from '../api/client';
import { LoginPage } from './LoginPage';

const login = vi.fn();

vi.mock('../api/client', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof ApiClientModule;
  return {
    ...actual,
    api: { ...actual.api, login: (...args: unknown[]) => login(...args) },
  };
});

vi.mock('../api/queries', () => ({
  useHealth: () => ({
    data: { status: 'ok', gateway_time: '2026-12-07T16:00:00Z', uptime_seconds: 60 },
    isError: false,
  }),
}));

function renderLogin(configured: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LoginPage session={{ authenticated: false, configured }} />
    </QueryClientProvider>,
  );
}

describe('LoginPage', () => {
  beforeEach(() => {
    login.mockReset();
  });

  it('connects with the server-side dashboard credential', async () => {
    login.mockResolvedValue({ authenticated: true, configured: true });
    renderLogin(true);
    await userEvent.click(screen.getByRole('button', { name: /Connect to gateway/i }));
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
  });

  it('disables connection and explains when the BFF is not configured', () => {
    renderLogin(false);
    expect(screen.getByRole('button', { name: /Connect to gateway/i })).toBeDisabled();
    expect(screen.getByText(/missing/i)).toBeInTheDocument();
    expect(screen.getByText(/HOMELAB_WEB_CLIENT_ID/)).toBeInTheDocument();
  });

  it('never renders a secret input', () => {
    renderLogin(true);
    expect(screen.queryByLabelText(/secret/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});
