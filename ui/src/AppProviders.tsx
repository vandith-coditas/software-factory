import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SunsetProvider, Toaster } from '@coditas-ai/sunset-ui';
import { useNavigate } from 'react-router';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

export function AppProviders({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  return (
    <QueryClientProvider client={queryClient}>
      <SunsetProvider theme="system" canvas navigate={(href) => navigate(href)}>
        {/* Sunset sets no base font: text without its own font-family (such as an empty state's description) would fall back to the browser's serif. */}
        <div style={{ fontFamily: 'var(--sunset-font-inter), sans-serif' }}>{children}</div>
        <Toaster />
      </SunsetProvider>
    </QueryClientProvider>
  );
}
