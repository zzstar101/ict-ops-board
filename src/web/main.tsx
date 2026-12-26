import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { MotionConfig } from 'motion/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster } from 'sileo';
import { TooltipProvider } from './components/primitives/tooltip.tsx';
import { router } from './router.tsx';

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

function AppToaster() {
  return (
    <Toaster
      position="top-right"
      offset={{ top: 74, right: 20 }}
      theme="light"
      options={{ roundness: 18, fill: '#18181c' }}
    />
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <TooltipProvider delay={260} closeDelay={80}>
        <QueryClientProvider client={qc}>
          <AppToaster />
          <RouterProvider router={router} />
        </QueryClientProvider>
      </TooltipProvider>
    </MotionConfig>
  </StrictMode>,
);
