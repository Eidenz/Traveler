import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

// Import translations
import translationEN from './locales/en/translation.json';
import translationFR from './locales/fr/translation.json';

// Resources configuration
const resources = {
  en: {
    translation: translationEN
  },
  fr: {
    translation: translationFR
  }
};

i18n
  // Detect user language
  .use(LanguageDetector)
  // Pass the i18n instance to react-i18next
  .use(initReactI18next)
  // Initialize i18next
  .init({
    resources,
    fallbackLng: 'en',
    // Only the languages we ship, by language alone: a browser reporting
    // 'fr-FR' or 'en-US' resolves to 'fr' / 'en'. Read the result from
    // i18n.resolvedLanguage: i18n.language (and the remembered value) keep
    // the regional code, which matches no flag in the switcher.
    supportedLngs: ['en', 'fr'],
    load: 'languageOnly',
    nonExplicitSupportedLngs: true,
    debug: import.meta.env.DEV,
    
    interpolation: {
      escapeValue: false, // React already safes from XSS
    },

    // Detection options
    detection: {
      order: ['localStorage', 'navigator'],
      lookupLocalStorage: 'language',
      caches: ['localStorage']
    }
  });

// Tell the browser which language the page is in: screen readers pick their
// voice from it, and a page shown in French is no longer offered for
// translation "from English".
const applyDocumentLanguage = () => {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = i18n.resolvedLanguage || 'en';
  }
};
applyDocumentLanguage();
i18n.on('languageChanged', applyDocumentLanguage);

export default i18n;