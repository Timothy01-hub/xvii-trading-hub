import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, reportClientError } from './api';
import type { BrandingSettings } from '../types/foundation';

export const DEFAULT_BRANDING: BrandingSettings = {
  appName: 'XVII™ | Trading hub💱 📊📈📉',
  appShortName: 'XVII Trading Hub',
  logoUrl: '/logo-placeholder.svg',
  faviconUrl: '/favicon.svg',
};

interface BrandingContextValue {
  branding: BrandingSettings;
  setBranding: (next: BrandingSettings) => void;
  refreshBranding: () => Promise<void>;
}

const BrandingContext = createContext<BrandingContextValue>({
  branding: DEFAULT_BRANDING,
  setBranding: () => {},
  refreshBranding: async () => {},
});

function applyDocumentBranding(b: BrandingSettings) {
  try {
    if (b.appName) {
      document.title = b.appName;
    }
    if (b.faviconUrl) {
      const iconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (iconLink) iconLink.href = b.faviconUrl;
    }
    const appleTitle = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
    if (appleTitle && b.appShortName) {
      appleTitle.content = b.appShortName;
    }
  } catch (err) {
    reportClientError('branding.applyDom', err);
  }
}

export function BrandingProvider({ children }: { children: React.ReactNode }) {
  const [branding, setBrandingState] = useState<BrandingSettings>(DEFAULT_BRANDING);

  const setBranding = useCallback((next: BrandingSettings) => {
    setBrandingState(next);
    applyDocumentBranding(next);
  }, []);

  const refreshBranding = useCallback(async () => {
    try {
      const res = await apiFetch<{ branding: BrandingSettings }>('/api/settings/branding');
      if (res.branding) {
        setBranding(res.branding);
      }
    } catch (err) {
      reportClientError('branding.load', err);
    }
  }, [setBranding]);

  useEffect(() => {
    applyDocumentBranding(DEFAULT_BRANDING);
    refreshBranding();
  }, [refreshBranding]);

  return (
    <BrandingContext.Provider value={{ branding, setBranding, refreshBranding }}>
      {children}
    </BrandingContext.Provider>
  );
}

export function useBranding() {
  return useContext(BrandingContext);
}
